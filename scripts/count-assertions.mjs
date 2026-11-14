// Assertion-count gate: read `npm test`'s *actual output* and sum every
// `N assertions` a suite prints, then compare the total with the baseline.
//
// Why this exists: the previous gate parsed with
//   awk -F': ' '/assertions PASS/{split($2, a, " "); s += a[1]}'
// For `test-plugin: 23 cases, 121 assertions PASS` that takes `$2`'s first
// word — 23 (cases), not 121 (assertions). So the "159 assertions" gate was
// really counting cases, and any suite that prints `X cases, Y assertions`
// made the total unmatchable (always red or quietly meaningless).
//
// Each suite's number is now produced by scripts/counting-assert.mjs (a Proxy
// around node:assert that counts only assertions which really passed), so a
// commented-out assert lowers the total instead of leaving a hand-written
// counter untouched.
//
// Usage:
//   npm test 2>&1 | tee /tmp/test.log
//   node scripts/count-assertions.mjs /tmp/test.log
//   node scripts/count-assertions.mjs < /tmp/test.log
//
// Exit code: 0 when the parsed total equals the baseline, 1 otherwise (or when
// no suite line could be parsed at all).

import { readFileSync } from 'node:fs'

// Baseline: 11 suites, 607 assertions (measured from `npm test` on 2026-11-13).
// The baseline is deliberately fixed — it is the ratchet that makes a deleted
// test (or a commented-out assertion) fail. Only the *actual* number comes from
// the output; this constant is what the actual number must match.
const BASELINE_ASSERTIONS = 607

const source = process.argv[2]
const text = source ? readFileSync(source, 'utf8') : readFileSync(0, 'utf8')

// Only lines ending in `PASS` count. On failure a suite prints
// `... failed, N assertions` (no PASS), which must not inflate the total.
// The optional `(\d+) cases, ` group keeps cases out of the captured number.
const SUITE_LINE = /^(.+?):\s+(?:(\d+) cases,\s+)?(\d+) assertions PASS\s*$/gm

const suites = []
for (const match of text.matchAll(SUITE_LINE)) {
  suites.push({
    name: match[1].trim(),
    cases: match[2] === undefined ? null : Number(match[2]),
    assertions: Number(match[3]),
  })
}

if (suites.length === 0) {
  console.error('✗ no `N assertions PASS` line found in the input: did the tests run? did the output format change?')
  process.exit(1)
}

const actual = suites.reduce((sum, suite) => sum + suite.assertions, 0)

for (const suite of suites) {
  const cases = suite.cases === null ? '' : `, ${suite.cases} cases`
  console.log(`  ${suite.name}: ${suite.assertions} assertions${cases}`)
}
console.log(`assertions: ${actual} (baseline ${BASELINE_ASSERTIONS})`)

if (actual !== BASELINE_ASSERTIONS) {
  console.error(
    `✗ assertion total ${actual} != baseline ${BASELINE_ASSERTIONS}: a test/an assertion was removed, ` +
      'or tests were added without updating BASELINE_ASSERTIONS in scripts/count-assertions.mjs',
  )
  process.exit(1)
}
