// Unit test for the client entry: src/client.js registers the DSH client
// module and its factory resolves React through the host's `require`.
// The module CSS/Three/wasm graph is loaded for real; scripts/wasm-loader.mjs
// makes the occt wasm importable outside esbuild. Run: npm test
import assert from 'node:assert/strict'
import { register } from 'node:module'

let assertions = 0
function ok(value, label) {
  assert.ok(value, label)
  assertions += 1
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
  assertions += 1
}

// The DSH client module loader is a global installed by the host before the
// bundle runs; capture the registration instead of letting it escape.
const registrations = []
globalThis.window = {
  __ModuleLoader__: {
    load(config) {
      registrations.push(config)
    },
  },
}

register(new URL('./wasm-loader.mjs', import.meta.url))
await import('../src/client.js')

eq(registrations.length, 1, 'client entry registers exactly one module')
const registration = registrations[0]
eq(registration.id, 'dsh-3d-viewer', 'module id is the plugin id')
eq(typeof registration.factory, 'function', 'module exposes a factory')

// The host only resolves modules DSH itself registered; React is the only one
// this factory is allowed to ask for.
const required = []
const fakeReact = {
  useEffect() {},
  useRef() {},
  useState() {},
  useMemo() {},
  createElement() {},
}
const plugin = registration.factory((name) => {
  required.push(name)
  if (name !== 'react') throw new Error(`unexpected require: ${name}`)
  return fakeReact
})
eq(required, ['react'], 'factory resolves React through require()')
ok(plugin && typeof plugin === 'object', 'factory returns the plugin object')
eq(plugin.inject, ['slots'], 'plugin injects the slots service')
eq(typeof plugin.apply, 'function', 'plugin exposes apply()')

// The factory must pass React through: createComponents() destructures it, so
// dropping the argument makes apply() throw before any registration happens.
const ctx = { inject() {} }
assert.doesNotThrow(() => plugin.apply(ctx), 'apply() runs with the required React')
assertions += 1
eq(plugin.apply(ctx), undefined, 'apply() has no return value')

console.log(`test-client: ${assertions} assertions PASS`)
