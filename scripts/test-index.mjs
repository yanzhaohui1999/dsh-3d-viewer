// Unit test for the host half (index.js): it re-exports a single no-op apply()
// so DSH can load the package without any side effects. Run: npm test
import assert, { assertionCount } from './counting-assert.mjs'

function ok(value, label) {
  assert.ok(value, label)
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
}

const before = new Set(Object.keys(globalThis))
const module = await import('../index.js')
const after = new Set(Object.keys(globalThis))
eq([...after].filter((key) => !before.has(key)), [], 'importing index.js installs no globals')
eq(Object.keys(module), ['apply'], 'index.js exports only apply')

const { apply } = module
eq(typeof apply, 'function', 'apply is a function')
eq(apply.name, 'apply', 'apply keeps its exported name')
eq(apply.length, 0, 'apply takes no declared arguments')
eq(apply(), undefined, 'apply() returns undefined')
eq(apply({ any: 'context' }), undefined, 'apply ignores a host context')
assert.doesNotThrow(() => apply(), 'apply() never throws')

const afterCall = new Set(Object.keys(globalThis))
eq([...afterCall].filter((key) => !before.has(key)), [], 'apply() has no global side effects')

console.log(`test-index: ${assertionCount()} assertions PASS`)
