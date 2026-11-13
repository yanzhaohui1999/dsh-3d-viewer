// Unit test for src/module.js: the two host registrations (native document
// preview + better-sidebar file viewer), the load() route/fetch contract, and
// the soft-degradation paths. src/module.js imports body.js, which imports the
// real three.js/wasm-backed viewer.js, so registerHooks() redirects that one
// specifier to a mock data:URL module before the dynamic import.
// Run: node scripts/test-plugin.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { UI_DICTIONARIES, LOCALE_NAMESPACE, detectLocale } from '../src/i18n.js'

const VIEWER_MOCK_URL = 'data:text/javascript,' + encodeURIComponent(`
export function extOf(path) {
  const clean = String(path || '').split(/[?#]/)[0]
  const m = /\\.([a-z0-9]+)$/i.exec(clean)
  return m ? m[1].toLowerCase() : ''
}
export function parseModel() { throw new Error('module tests never parse') }
export class ModelViewer { constructor() { throw new Error('module tests never render') } }
`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './viewer.js' && context.parentURL?.endsWith('/src/body.js')) {
      return { url: VIEWER_MOCK_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { createPlugin, VIEWER_EXTS, BODY_ID, VIEWER_ID } = await import('../src/module.js')

// ---------------------------------------------------------------------------
// Assertion helpers.
// ---------------------------------------------------------------------------
let assertions = 0

function ok(value, label = '') {
  assert.ok(value, label)
  assertions += 1
}
function is(actual, expected, label = '') {
  assert.equal(actual, expected, label)
  assertions += 1
}
function eq(actual, expected, label = '') {
  assert.deepEqual(actual, expected, label)
  assertions += 1
}

// ---------------------------------------------------------------------------
// Fake host: React is only needed for createElement here (components are
// invoked directly, never mounted, by the module tests).
// ---------------------------------------------------------------------------
const fakeReact = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
}

function makeLocale() {
  return {
    registered: [],
    bound: [],
    register(namespace, dictionaries) {
      this.registered.push({ namespace, dictionaries })
      return 'locale-registration'
    },
    bind(namespace) {
      this.bound.push(namespace)
      return (key) => `host:${key}`
    },
  }
}

function makeDevice(options = {}) {
  const rec = {
    injections: [],
    ctxEffects: [],
    scopeEffects: [],
    previews: [],
    slotRegistrations: [],
    slotInjections: [],
    fileViewers: [],
    hostRoutes: [],
  }
  const locale = options.locale === null ? undefined : makeLocale()

  const slots = options.slots === false ? undefined : {
    register(definition, component) {
      rec.slotRegistrations.push({ definition, component })
      return 'slot-registration'
    },
    inject(name, factory) {
      rec.slotInjections.push({ name, factory })
      return 'slot-injection'
    },
  }

  const previews = options.previews === false ? undefined : {
    register(definition) {
      if (options.previewsThrow) throw new Error('previews exploded')
      rec.previews.push(definition)
      return 'preview-registration'
    },
  }

  const sidebar = options.sidebar === false ? undefined : {
    registerFileViewer(definition) {
      if (options.fileViewerThrow) throw new Error('file viewer exploded')
      rec.fileViewers.push(definition)
      return 'file-viewer-registration'
    },
  }
  if (sidebar && options.hostRouteUrl) {
    sidebar.hostRouteUrl = (relative) => {
      rec.hostRoutes.push(relative)
      return `https://sidebar.host/${relative}`
    }
  }

  const ctx = {
    effect(fn, label) {
      const value = fn()
      rec.ctxEffects.push({ label, value })
      return value
    },
    inject(names, callback) {
      if (options.inject === 'throws') throw new Error('inject exploded')
      rec.injections.push({ names, callback })
    },
    slots,
    documentPreviews: previews,
    betterSidebar: sidebar,
  }
  if (locale) ctx.get = (name) => (name === 'locale' ? locale : undefined)
  if (options.inject === 'missing') delete ctx.inject

  function scopeFor(overrides = {}) {
    const missing = new Set(overrides.missing || [])
    const scope = {}
    if (!missing.has('slots')) scope.slots = overrides.slots === undefined ? slots : overrides.slots
    if (!missing.has('documentPreviews')) scope.documentPreviews = overrides.previews === undefined ? previews : overrides.previews
    if (!missing.has('betterSidebar')) scope.betterSidebar = overrides.sidebar === undefined ? sidebar : overrides.sidebar
    if (overrides.effect !== 'none') {
      scope.effect = (fn, label) => {
        const value = fn()
        rec.scopeEffects.push({ label, value })
        return value
      }
    }
    return scope
  }

  return { rec, ctx, locale, slots, previews, sidebar, scopeFor }
}

function applyPlugin(device) {
  const plugin = createPlugin(fakeReact)
  const result = plugin.apply(device.ctx)
  return { plugin, result }
}

function injectionFor(device, service) {
  const entry = device.rec.injections.find((item) => item.names.includes(service))
  if (!entry) throw new Error(`no injection for ${service}`)
  return entry
}
function invokeNative(device, scope) {
  injectionFor(device, 'documentPreviews').callback(scope || device.scopeFor())
}
function invokeSidebar(device, scope) {
  injectionFor(device, 'betterSidebar').callback(scope || device.scopeFor())
}

function captureWarn(fn) {
  const calls = []
  const original = console.warn
  console.warn = (...args) => { calls.push(args) }
  try {
    fn()
  } finally {
    console.warn = original
  }
  return calls
}

async function withFetch(responseFactory, fn) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return responseFactory(url, init)
  }
  try {
    return await fn(calls)
  } finally {
    globalThis.fetch = original
  }
}

async function withDocument(baseURI, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document')
  const previous = globalThis.document
  globalThis.document = { baseURI }
  try {
    return await fn()
  } finally {
    if (had) globalThis.document = previous
    else delete globalThis.document
  }
}

function methodLabels(effects) {
  return effects.map((entry) => entry.label)
}

// ---------------------------------------------------------------------------
// Cases.
// ---------------------------------------------------------------------------
const cases = []
function test(name, fn) {
  cases.push({ name, fn })
}

test('constants keep their exact exported values', () => {
  eq(VIEWER_EXTS, ['step', 'stp', 'stl', 'glb', 'gltf'])
  is(new Set(VIEWER_EXTS).size, 5)
  is(BODY_ID, 'dsh-3d-viewer:body')
  is(VIEWER_ID, 'dsh-3d-viewer:file')
})

test('createPlugin returns inject ["slots"] and apply()', () => {
  const plugin = createPlugin(fakeReact)
  eq(Object.keys(plugin).sort(), ['apply', 'inject'])
  eq(plugin.inject, ['slots'])
  is(typeof plugin.apply, 'function')
})

test('apply() injects both host scopes in order and returns undefined', () => {
  const device = makeDevice()
  const { result } = applyPlugin(device)
  is(result, undefined)
  is(device.rec.injections.length, 2)
  eq(device.rec.injections[0].names, ['slots', 'documentPreviews'])
  eq(device.rec.injections[1].names, ['betterSidebar'])
  is(typeof device.rec.injections[0].callback, 'function')
  is(typeof device.rec.injections[1].callback, 'function')
})

test('native registration payload matches the document-previews contract', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeNative(device)
  is(device.rec.previews.length, 1)
  const definition = device.rec.previews[0]
  is(definition.id, BODY_ID)
  is(definition.extensions, VIEWER_EXTS)
  is(definition.binaryExtensions, VIEWER_EXTS)
  is(definition.priority, 'extension')
  is(definition.loading, 'bytes-complete')
  is(definition.wrap, false)
  is(typeof definition.title, 'function')
  is(definition.title(), 'host:title')
})

test('native slots.inject registers the body under the right name/key', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeNative(device)
  is(device.rec.slotInjections.length, 1)
  is(device.rec.slotInjections[0].name, 'sidebar.right.tab.document')
  const handle = device.rec.slotInjections[0].factory()
  is(handle, 'slot-registration')
  is(device.rec.slotRegistrations.length, 1)
  eq(device.rec.slotRegistrations[0].definition, {
    name: 'sidebar.right.tab.document',
    key: BODY_ID,
  })
  is(typeof device.rec.slotRegistrations[0].component, 'function')
})

test('native slot component turns bytes content into a ViewerSurface vnode', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeNative(device)
  device.rec.slotInjections[0].factory()
  const component = device.rec.slotRegistrations[0].component
  const data = new ArrayBuffer(3)
  const vnode = component({ content: { kind: 'bytes', data }, resourceAddress: '/models/x.stl' })
  is(typeof vnode.type, 'function')
  is(vnode.props.bytes, data)
  is(vnode.props.path, '/models/x.stl')
  const otherKind = component({ content: { kind: 'url', data: 'ignored' }, resourceAddress: '/x.glb' })
  is(otherKind.props.bytes, undefined)
  is(otherKind.props.path, '/x.glb')
})

test('native effects use the injected scope and carry labels', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeNative(device)
  eq(methodLabels(device.rec.scopeEffects), [
    'dsh-3d-viewer: native metadata',
    'dsh-3d-viewer: native body',
  ])
  eq(device.rec.scopeEffects.map((entry) => entry.value), ['preview-registration', 'slot-injection'])
  eq(methodLabels(device.rec.ctxEffects), ['dsh-3d-viewer: locale dictionaries'])
  is(device.locale.registered.length, 1)
  is(device.locale.registered[0].namespace, LOCALE_NAMESPACE)
  eq(Object.keys(device.locale.registered[0].dictionaries).sort(), ['en', 'zh'])
})

test('better-sidebar registration payload matches the file-viewer contract', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device)
  is(device.rec.fileViewers.length, 1)
  const definition = device.rec.fileViewers[0]
  is(definition.id, VIEWER_ID)
  is(definition.title, 'host:title')
  is(definition.exts, VIEWER_EXTS)
  is(definition.priority, 20)
  is(definition.fetchStrategy, 'custom')
  is(typeof definition.load, 'function')
  is(typeof definition.component, 'function')
  const data = new ArrayBuffer(5)
  const vnode = definition.component({ customData: { buffer: data }, path: '/models/a.glb' })
  is(typeof vnode.type, 'function')
  is(vnode.props.bytes, data)
  is(vnode.props.path, '/models/a.glb')
})

test('better-sidebar effect is registered through the scoped effect', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device)
  eq(methodLabels(device.rec.scopeEffects), ['dsh-3d-viewer: better-sidebar viewer'])
  is(device.rec.scopeEffects[0].value, 'file-viewer-registration')
  eq(methodLabels(device.rec.ctxEffects), ['dsh-3d-viewer: locale dictionaries'])
})

test('load() uses service.hostRouteUrl and forwards signal/query', async () => {
  const device = makeDevice({ hostRouteUrl: true })
  applyPlugin(device)
  invokeSidebar(device)
  const definition = device.rec.fileViewers[0]
  const signal = { aborted: false }
  const payload = new ArrayBuffer(9)
  await withFetch(() => ({ ok: true, status: 200, arrayBuffer: async () => payload }), async (calls) => {
    const result = await definition.load('/models/car stl.stl', { sessionId: 'session-42' }, signal)
    is(calls.length, 1)
    const url = new URL(calls[0].url)
    is(url.origin, 'https://sidebar.host')
    is(url.pathname, '/sidebar/file')
    is(url.searchParams.get('sessionId'), 'session-42')
    is(url.searchParams.get('path'), '/models/car stl.stl')
    eq([...url.searchParams.keys()].sort(), ['path', 'sessionId'])
    is(calls[0].init.signal, signal)
    is(device.rec.hostRoutes.length, 1)
    ok(device.rec.hostRoutes[0].startsWith('sidebar/file?'))
    is(result.path, '/models/car stl.stl')
    is(result.buffer, payload)
  })
})

test('load() falls back to document.baseURI without a service route', async () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device)
  const definition = device.rec.fileViewers[0]
  await withDocument('https://dsh.example/workspace/', async () => {
    await withFetch(() => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(1) }), async (calls) => {
      const result = await definition.load('docs/cube.stl', { sessionId: 's-1' }, undefined)
      const url = new URL(calls[0].url)
      is(url.origin, 'https://dsh.example')
      is(url.pathname, '/workspace/sidebar/file')
      is(url.searchParams.get('sessionId'), 's-1')
      is(url.searchParams.get('path'), 'docs/cube.stl')
      is(result.path, 'docs/cube.stl')
      is(result.buffer.byteLength, 1)
      is(calls[0].init.signal, undefined)
    })
  })
})

test('load() rejects with the HTTP status when the response is not ok', async () => {
  const device = makeDevice({ hostRouteUrl: true })
  applyPlugin(device)
  invokeSidebar(device)
  const definition = device.rec.fileViewers[0]
  await withFetch(() => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }), async (calls) => {
    await assert.rejects(
      definition.load('/missing.stl', { sessionId: 's' }, undefined),
      (error) => {
        is(error.message, '读取失败：HTTP 404')
        return true
      },
      'non-ok response rejects with the status',
    )
    assertions += 1
    is(calls.length, 1)
    is(device.rec.hostRoutes.length, 1)
  })
})

test('missing documentPreviews only warns and the sidebar path still works', () => {
  const device = makeDevice({ previews: false })
  applyPlugin(device)
  const warnings = captureWarn(() => invokeNative(device))
  is(warnings.length, 1)
  ok(String(warnings[0][0]).includes('原生文档预览未注册'))
  ok(String(warnings[0][1]?.message).includes('documentPreviews 服务不存在'))
  is(device.rec.previews.length, 0)
  is(device.rec.slotRegistrations.length, 0)
  invokeSidebar(device)
  is(device.rec.fileViewers.length, 1)
})

test('missing slots service warns and skips native registration', () => {
  const device = makeDevice({ slots: false })
  applyPlugin(device)
  const warnings = captureWarn(() => invokeNative(device))
  is(warnings.length, 1)
  ok(String(warnings[0][0]).includes('原生文档预览未注册'))
  ok(String(warnings[0][1]?.message).includes('slots 服务不存在'))
  is(device.rec.previews.length, 0)
  is(device.rec.slotRegistrations.length, 0)
})

test('a throwing documentPreviews.register is contained by the soft fallback', () => {
  const device = makeDevice({ previewsThrow: true })
  applyPlugin(device)
  const warnings = captureWarn(() => invokeNative(device))
  is(warnings.length, 1)
  ok(String(warnings[0][0]).includes('原生文档预览未注册'))
  ok(String(warnings[0][1]?.message).includes('previews exploded'))
  is(device.rec.slotRegistrations.length, 0)
})

test('apply() without ctx.inject warns twice and registers nothing', () => {
  const device = makeDevice({ inject: 'missing' })
  const warnings = captureWarn(() => applyPlugin(device))
  is(warnings.length, 2)
  ok(String(warnings[0][0]).includes('原生文档预览接入失败'))
  ok(String(warnings[1][0]).includes('ctx.inject 不可用'))
  is(device.rec.injections.length, 0)
  is(device.rec.fileViewers.length, 0)
  is(device.rec.previews.length, 0)
  eq(methodLabels(device.rec.ctxEffects), ['dsh-3d-viewer: locale dictionaries'])
})

test('apply() survives ctx.inject throwing', () => {
  const device = makeDevice({ inject: 'throws' })
  const warnings = captureWarn(() => applyPlugin(device))
  is(warnings.length, 2)
  ok(String(warnings[0][0]).includes('原生文档预览接入失败'))
  ok(String(warnings[1][0]).includes('better-sidebar 接入失败'))
  is(device.rec.injections.length, 0)
  is(device.rec.fileViewers.length, 0)
})

test('a better-sidebar service without registerFileViewer is a silent no-op', () => {
  const device = makeDevice()
  applyPlugin(device)
  const emptyService = {}
  const warnings = captureWarn(() => invokeSidebar(device, device.scopeFor({ sidebar: emptyService })))
  eq(warnings, [])
  is(device.rec.fileViewers.length, 0)
  eq(device.rec.scopeEffects, [])
})

test('a throwing registerFileViewer warns instead of escaping apply', () => {
  const device = makeDevice({ fileViewerThrow: true })
  applyPlugin(device)
  const warnings = captureWarn(() => invokeSidebar(device))
  is(warnings.length, 1)
  ok(String(warnings[0][0]).includes('better-sidebar 文件预览器未注册'))
  ok(String(warnings[0][1]?.message).includes('file viewer exploded'))
  is(device.rec.fileViewers.length, 0)
})

test('scope.betterSidebar falls back to ctx.betterSidebar', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device, device.scopeFor({ missing: ['betterSidebar'] }))
  is(device.rec.fileViewers.length, 1)
  is(device.rec.fileViewers[0].id, VIEWER_ID)
})

test('scope.betterSidebar wins over ctx.betterSidebar', () => {
  const registered = []
  const scopeService = {
    registerFileViewer(definition) {
      registered.push(definition)
      return 'scope-file-viewer'
    },
  }
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device, device.scopeFor({ sidebar: scopeService }))
  is(registered.length, 1)
  is(registered[0].id, VIEWER_ID)
  is(device.rec.fileViewers.length, 0)
})

test('the scoped effect is optional: ctx.effect is used when absent', () => {
  const device = makeDevice()
  applyPlugin(device)
  invokeSidebar(device, device.scopeFor({ effect: 'none' }))
  is(device.rec.fileViewers.length, 1)
  eq(methodLabels(device.rec.ctxEffects), [
    'dsh-3d-viewer: locale dictionaries',
    'dsh-3d-viewer: better-sidebar viewer',
  ])
  is(device.rec.ctxEffects[1].value, 'file-viewer-registration')
  eq(device.rec.scopeEffects, [])
})

test('without a locale service the local dictionary supplies the title', () => {
  const device = makeDevice({ locale: null })
  applyPlugin(device)
  invokeNative(device)
  const expected = UI_DICTIONARIES[detectLocale()].title
  is(device.rec.previews[0].title(), expected)
  eq(methodLabels(device.rec.ctxEffects), [])
  invokeSidebar(device)
  is(device.rec.fileViewers[0].title, expected)
})

// ---------------------------------------------------------------------------
// Runner.
// ---------------------------------------------------------------------------
const failures = []
for (const entry of cases) {
  try {
    await entry.fn()
  } catch (error) {
    failures.push({ name: entry.name, error })
  }
}

if (failures.length > 0) {
  for (const failure of failures) {
    const message = failure.error && failure.error.stack ? failure.error.stack : String(failure.error)
    console.error(`FAIL test-plugin › ${failure.name}\n  ${message.split('\n').join('\n  ')}`)
  }
  console.error(`test-plugin: ${cases.length - failures.length}/${cases.length} cases passed, ${failures.length} failed, ${assertions} assertions`)
  process.exitCode = 1
} else {
  console.log(`test-plugin: ${cases.length} cases, ${assertions} assertions PASS`)
}
