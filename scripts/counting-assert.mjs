// Counting wrapper around node:assert/strict — the only source of the
// `N assertions` number each suite prints.
//
// Every suite used to carry a hand-written counter next to the assert:
//
//   let assertions = 0
//   function ok(value, label) {
//     assert.ok(value, label)
//     assertions += 1          // ← independent statement, not the assert
//   }
//
// Commenting out the `assert.*` line left `assertions += 1` behind, so the
// suite printed the same total and scripts/count-assertions.mjs (the CI gate)
// stayed green: the number was self-reported, not measured.
//
// Here the count is a side effect of the real assertion. `count` only moves
// after node:assert returns without throwing; the async assertions
// (rejects/doesNotReject) count only once their promise resolves. A
// commented-out assert therefore drops the printed number, and there is no
// counter left to bump by hand.
//
// Usage:
//   import assert, { assertionCount } from './counting-assert.mjs'
//   assert.equal(actual, expected, 'label')
//   console.log(`test-x: ${assertionCount()} assertions PASS`)
import realAssert from 'node:assert/strict'

let count = 0

/** How many assertions have actually passed so far. */
export function assertionCount() {
  return count
}

function record(result) {
  if (result && typeof result.then === 'function') {
    return result.then((value) => {
      count += 1
      return value
    })
  }
  count += 1
  return result
}

const assert = new Proxy(realAssert, {
  apply(target, thisArg, args) {
    return record(Reflect.apply(target, thisArg, args))
  },
  get(target, prop) {
    const value = Reflect.get(target, prop)
    // AssertionError and friends stay untouched; only callable assertions are
    // wrapped. The wrapped methods do not rely on `this`, so call them with
    // the real assert as receiver.
    if (typeof value !== 'function') return value
    return function counted(...args) {
      return record(Reflect.apply(value, target, args))
    }
  },
})

export default assert
