// Unit test for src/body.js: React component wiring, viewer lifecycle and byte
// normalization. Plain Node, no browser: src/viewer.js pulls in three.js, the
// occt wasm and a WebGL context, so registerHooks() redirects only the
// `./viewer.js` specifier imported by src/body.js to a data:URL mock. The mock
// forwards to globalThis.__viewerMock, which each case installs. dispose.js and
// i18n.js stay real (the teardown assertions use the real disposeObject3D).
// Run: node scripts/test-body.mjs
import assert, { assertionCount } from './counting-assert.mjs'
import { registerHooks } from 'node:module'

const VIEWER_MOCK_URL = 'data:text/javascript,' + encodeURIComponent(`
export function extOf(path) {
  const clean = String(path || '').split(/[?#]/)[0]
  const m = /\\.([a-z0-9]+)$/i.exec(clean)
  return m ? m[1].toLowerCase() : ''
}
export function parseModel(buffer, ext) {
  const mock = globalThis.__viewerMock
  if (!mock || typeof mock.parseModel !== 'function') throw new Error('viewer mock is not installed')
  return mock.parseModel(buffer, ext)
}
export class ModelViewer {
  constructor(host) {
    const mock = globalThis.__viewerMock
    if (!mock || typeof mock.ModelViewer !== 'function') throw new Error('viewer mock is not installed')
    return new mock.ModelViewer(host)
  }
}
`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './viewer.js' && context.parentURL?.endsWith('/src/body.js')) {
      return { url: VIEWER_MOCK_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { createComponents } = await import('../src/body.js')

// ---------------------------------------------------------------------------
// Assertion helpers: the printed count comes from counting-assert.mjs, which
// counts only real assert calls (a commented-out assert drops the number).
// ---------------------------------------------------------------------------
function ok(value, label = '') {
  assert.ok(value, label)
}
function is(actual, expected, label = '') {
  assert.equal(actual, expected, label)
}
function eq(actual, expected, label = '') {
  assert.deepEqual(actual, expected, label)
}
// ---------------------------------------------------------------------------
// Fake React: hooks are driven for real (refs stay stable by call order, state
// setters update their cell, effects are collected and run by hand).
// ---------------------------------------------------------------------------
function depsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false
  return a.every((value, index) => Object.is(value, b[index]))
}

function makeReact() {
  const created = []
  let active = null

  function createElement(type, props, ...children) {
    const flat = []
    const push = (child) => {
      if (Array.isArray(child)) child.forEach(push)
      else flat.push(child)
    }
    children.forEach(push)
    const vnode = { type, props: props || {}, children: flat }
    created.push(vnode)
    return vnode
  }

  const React = {
    createElement,
    useRef(initial) { return active.ref(initial) },
    useState(initial) { return active.state(initial) },
    useMemo(factory, deps) { return active.memo(factory, deps) },
    useEffect(effect, deps) { active.effect(effect, deps) },
  }

  function mount(Component, props) {
    const inst = {
      Component,
      props,
      vnode: null,
      renders: 0,
      refs: [],
      states: [],
      memos: [],
      setStateCalls: [],
      pending: [],
      effectSlots: [],
    }
    let refIndex = 0
    let stateIndex = 0
    let memoIndex = 0
    let effectIndex = 0

    const hooks = {
      ref(initial) {
        const index = refIndex++
        if (!inst.refs[index]) inst.refs[index] = { current: initial }
        return inst.refs[index]
      },
      state(initial) {
        const index = stateIndex++
        if (!(index in inst.states)) inst.states[index] = initial
        const setter = (value) => {
          inst.states[index] = typeof value === 'function' ? value(inst.states[index]) : value
          inst.setStateCalls.push({ index, value: inst.states[index] })
        }
        return [inst.states[index], setter]
      },
      memo(factory, deps) {
        const index = memoIndex++
        const slot = inst.memos[index]
        if (slot && deps && depsEqual(slot.deps, deps)) return slot.value
        const value = factory()
        inst.memos[index] = { value, deps }
        return value
      },
      effect(effect, deps) {
        inst.pending.push({ index: effectIndex++, effect, deps })
      },
    }

    function render(nextProps) {
      if (nextProps !== undefined) inst.props = nextProps
      refIndex = 0
      stateIndex = 0
      memoIndex = 0
      effectIndex = 0
      inst.pending = []
      inst.renders += 1
      active = hooks
      try {
        inst.vnode = Component(inst.props)
      } finally {
        active = null
      }
      return inst.vnode
    }

    // Effects run only when their dependency list changed since the last run.
    function runEffects() {
      for (const entry of inst.pending) {
        let slot = inst.effectSlots[entry.index]
        if (!slot) slot = inst.effectSlots[entry.index] = { deps: undefined, cleanup: undefined, runs: 0 }
        if (slot.deps !== undefined && entry.deps !== undefined && depsEqual(slot.deps, entry.deps)) continue
        if (typeof slot.cleanup === 'function') slot.cleanup()
        slot.deps = entry.deps
        const cleanup = entry.effect()
        slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined
        slot.runs += 1
      }
    }

    function cleanupAt(index) {
      const slot = inst.effectSlots[index]
      if (!slot || typeof slot.cleanup !== 'function') return false
      const cleanup = slot.cleanup
      slot.cleanup = undefined
      slot.deps = undefined
      cleanup()
      return true
    }

    function unmount() {
      for (let index = inst.effectSlots.length - 1; index >= 0; index -= 1) cleanupAt(index)
    }

    Object.assign(inst, { render, runEffects, cleanupAt, unmount, created })
    render()
    return inst
  }

  return { React, mount, created }
}

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------
function makeT() {
  const calls = []
  const t = (key, params) => {
    calls.push(params === undefined ? { key } : { key, params })
    return params === undefined ? `t:${key}` : `t:${key}:${JSON.stringify(params)}`
  }
  t.calls = calls
  t.callsFor = (key) => calls.filter((call) => call.key === key)
  t.last = (key) => t.callsFor(key).at(-1)
  return t
}

function makeHost() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener(type, fn) {
      const list = listeners.get(type) || []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((entry) => entry !== fn))
    },
    fire(type) {
      for (const fn of listeners.get(type) || []) fn({ type })
    },
  }
}

function makeViewerMock(options = {}) {
  const calls = { construct: [], setModel: [], fit: [], screenshot: [], dispose: 0, parse: [] }
  const viewers = []
  function ModelViewer(host) {
    calls.construct.push(host)
    if (options.throwOnConstruct) throw new Error('WebGLRenderer: no context')
    const viewer = {
      host,
      disposed: false,
      setModel(model) { calls.setModel.push(model) },
      fit(kind) { calls.fit.push(kind) },
      screenshot(name) { calls.screenshot.push(name) },
      dispose() {
        viewer.disposed = true
        calls.dispose += 1
      },
    }
    viewers.push(viewer)
    return viewer
  }
  return { calls, viewers, ModelViewer }
}

function resolvedParse(model) {
  const calls = []
  const parseModel = (buffer, ext) => {
    calls.push({ buffer, ext })
    return Promise.resolve(model)
  }
  parseModel.calls = calls
  return parseModel
}

function pendingParse() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  const calls = []
  const parseModel = (buffer, ext) => {
    calls.push({ buffer, ext })
    return promise
  }
  parseModel.calls = calls
  parseModel.resolve = resolve
  parseModel.reject = reject
  return parseModel
}

function makeDisposableGroup() {
  const log = { geometry: [], material: [], texture: [] }
  const group = {
    traverse(callback) {
      callback({
        geometry: { dispose: () => log.geometry.push('g1') },
        material: {
          name: 'm1',
          map: { isTexture: true, dispose: () => log.texture.push('t1') },
          dispose: () => log.material.push('m1'),
        },
      })
      callback({
        geometry: { dispose: () => log.geometry.push('g2') },
        material: [
          { name: 'm2', dispose: () => log.material.push('m2') },
          { name: 'm3', dispose: () => log.material.push('m3') },
        ],
      })
    },
  }
  return { group, log }
}

function makeModel(overrides = {}) {
  const disposable = makeDisposableGroup()
  return {
    group: disposable.group,
    log: disposable.log,
    triangles: 12,
    points: 0,
    segments: 0,
    size: [10, 10, 10],
    unit: 'mm',
    ...overrides,
  }
}

async function withViewerMock({ viewer = makeViewerMock(), parseModel }, fn) {
  const previous = globalThis.__viewerMock
  globalThis.__viewerMock = { ModelViewer: viewer.ModelViewer, parseModel }
  try {
    return await fn({ viewer, parseModel })
  } finally {
    if (previous === undefined) delete globalThis.__viewerMock
    else globalThis.__viewerMock = previous
  }
}

async function withWarn(fn) {
  const calls = []
  const original = console.warn
  console.warn = (...args) => { calls.push(args) }
  try {
    await fn()
  } finally {
    console.warn = original
  }
  return calls
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

function makeSurface({ bytes = new ArrayBuffer(8), path = '/models/a.stl' } = {}) {
  const t = makeT()
  const renderer = makeReact()
  const components = createComponents(renderer.React, t)
  const inst = renderer.mount(components.ViewerSurface, { bytes, path })
  const host = makeHost()
  return { t, renderer, components, inst, host }
}

function collect(root, predicate) {
  const out = []
  const visit = (node) => {
    if (node == null) return
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    if (typeof node !== 'object') return
    if (predicate(node)) out.push(node)
    for (const child of node.children || []) visit(child)
  }
  visit(root)
  return out
}

function buttons(inst) {
  return collect(inst.vnode, (node) => node.type === 'button')
}
function buttonLabels(inst) {
  return buttons(inst).map((button) => button.children[0])
}
function footerText(inst) {
  const footer = inst.vnode.children[2]
  return footer?.children?.[0]
}
function hostNode(inst) {
  return collect(inst.vnode, (node) => node.props?.ref === inst.refs[0])[0]
}

// ---------------------------------------------------------------------------
// Cases.
// ---------------------------------------------------------------------------
const cases = []
function test(name, fn) {
  cases.push({ name, fn })
}

test('createComponents exposes the three components', () => {
  const { React } = makeReact()
  const components = createComponents(React, makeT())
  eq(Object.keys(components).sort(), ['NativeBody', 'SidebarBody', 'ViewerSurface'])
  is(typeof components.ViewerSurface, 'function')
  is(typeof components.SidebarBody, 'function')
  is(typeof components.NativeBody, 'function')
})

test('ViewerSurface renders toolbar, host and loading footer', () => {
  const { t, inst } = makeSurface()
  is(inst.vnode.type, 'div')
  is(inst.vnode.children.length, 3)
  eq(buttonLabels(inst), ['t:fit', 't:front', 't:top', 't:side', 't:iso', 't:shot'])
  is(buttons(inst).length, 6)
  ok(hostNode(inst), 'host div carries the host ref')
  is(footerText(inst), 't:loading')
  eq(t.last('loading'), { key: 'loading' })
})

test('missing host: no viewer, no parse, no state change', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer, parseModel }) => {
    const { inst } = makeSurface()
    // hostRef.current stays null: the effect must bail out before any WebGL work.
    inst.runEffects()
    is(viewer.calls.construct.length, 0)
    is(parseModel.calls.length, 0)
    eq(inst.setStateCalls, [])
    eq(inst.effectSlots.map((slot) => slot.cleanup), [undefined, undefined])
    is(inst.refs[1].current, null)
  })
})

test('empty bytes: noContent error state, viewer never built', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer, parseModel }) => {
    const { t, inst, host } = makeSurface({ bytes: null })
    inst.refs[0].current = host
    inst.runEffects()
    eq(inst.setStateCalls, [{ index: 0, value: { kind: 'error', message: 't:noContent' } }])
    eq(t.last('noContent'), { key: 'noContent' })
    is(viewer.calls.construct.length, 0)
    is(parseModel.calls.length, 0)
    is(inst.refs[1].current, null)
  })
})

test('unsupported bytes object: treated as no content', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer, parseModel }) => {
    const { t, inst, host } = makeSurface({ bytes: { length: 3 } })
    inst.refs[0].current = host
    inst.runEffects()
    eq(inst.setStateCalls, [{ index: 0, value: { kind: 'error', message: 't:noContent' } }])
    is(t.last('noContent').key, 'noContent')
    is(viewer.calls.construct.length, 0)
    is(parseModel.calls.length, 0)
  })
})

test('ready path: viewer built, model set, ready state carries stats', async () => {
  const model = makeModel({ triangles: 123, size: [10, 10, 10] })
  const parseModel = resolvedParse(model)
  await withViewerMock({ parseModel }, async ({ viewer }) => {
    const { t, inst, host } = makeSurface({ bytes: new ArrayBuffer(16), path: '/models/cube.STL?download=1' })
    inst.refs[0].current = host
    inst.runEffects()
    is(viewer.calls.construct.length, 1)
    is(viewer.calls.construct[0], host)
    is(parseModel.calls.length, 1)
    is(parseModel.calls[0].buffer.byteLength, 16)
    is(parseModel.calls[0].ext, 'stl')
    eq(inst.setStateCalls[0].value, { kind: 'loading' })
    await tick()
    is(inst.setStateCalls.length, 2)
    eq(inst.setStateCalls[1].value, {
      kind: 'ready', triangles: 123, points: 0, segments: 0, size: [10, 10, 10], unit: 'mm',
    })
    is(viewer.calls.setModel.length, 1)
    is(viewer.calls.setModel[0], model)
    is(inst.states[0].kind, 'ready')

    inst.render()
    is(footerText(inst), 't:stats:{"triangles":123,"size":"10.00 × 10.00 × 10.00","unit":"mm"}')
    eq(t.last('stats').params, { triangles: 123, size: '10.00 × 10.00 × 10.00', unit: 'mm' })
  })
})

test('point cloud: triangles stay 0 and the footer adds the point count', async () => {
  const model = makeModel({ triangles: 0, points: 6, size: [1, 1, 1], unit: 'm' })
  await withViewerMock({ parseModel: resolvedParse(model) }, async ({ viewer }) => {
    const { t, inst, host } = makeSurface({ bytes: new ArrayBuffer(16), path: '/models/cloud.GLB' })
    inst.refs[0].current = host
    inst.runEffects()
    await tick()
    eq(inst.setStateCalls[1].value, {
      kind: 'ready', triangles: 0, points: 6, segments: 0, size: [1, 1, 1], unit: 'm',
    })
    is(viewer.calls.setModel.length, 1)
    inst.render()
    is(
      footerText(inst),
      't:stats:{"triangles":0,"size":"1.00 × 1.00 × 1.00","unit":"m"} · t:points:{"points":6}',
    )
    eq(t.last('points').params, { points: 6 })
    is(t.callsFor('segments').length, 0)
  })
})

test('parse rejection surfaces the error message in the footer', async () => {
  const parseModel = pendingParse()
  await withViewerMock({ parseModel }, async ({ viewer }) => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    is(viewer.calls.construct.length, 1)
    is(parseModel.calls.length, 1)
    parseModel.reject(new Error('STL 解析失败'))
    await tick()
    is(inst.setStateCalls.at(-1).value.kind, 'error')
    is(inst.setStateCalls.at(-1).value.message, 'STL 解析失败')
    is(viewer.calls.setModel.length, 0)
    inst.render()
    is(footerText(inst), 'STL 解析失败')
  })
})

test('WebGL construction failure degrades to webglUnavailable', async () => {
  const viewer = makeViewerMock({ throwOnConstruct: true })
  await withViewerMock({ viewer, parseModel: resolvedParse(makeModel()) }, async ({ parseModel }) => {
    const { t, inst, host } = makeSurface()
    inst.refs[0].current = host
    const warnings = await withWarn(() => inst.runEffects())
    eq(warnings.length, 1)
    ok(String(warnings[0][0]).includes('WebGL 初始化失败'))
    is(inst.setStateCalls.length, 1)
    eq(inst.setStateCalls[0].value, { kind: 'error', message: 't:webglUnavailable' })
    is(t.last('webglUnavailable').key, 'webglUnavailable')
    is(parseModel.calls.length, 0)
    is(inst.refs[1].current, null)
    is(inst.cleanupAt(0), false)
    inst.render()
    is(footerText(inst), 't:webglUnavailable')
  })
})

test('unmount disposes the viewer and clears the ref', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer }) => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    await tick()
    is(viewer.calls.dispose, 0)
    is(inst.refs[1].current, viewer.viewers[0])
    inst.unmount()
    is(viewer.calls.dispose, 1)
    is(viewer.viewers[0].disposed, true)
    is(inst.refs[1].current, null)
    inst.unmount()
    is(viewer.calls.dispose, 1)
  })
})

test('unmount while parsing disposes the late model with real disposeObject3D', async () => {
  const model = makeModel()
  const parseModel = pendingParse()
  await withViewerMock({ parseModel }, async ({ viewer }) => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    is(parseModel.calls.length, 1)
    inst.unmount()
    is(viewer.calls.dispose, 1)
    parseModel.resolve(model)
    await tick()
    eq(model.log.geometry, ['g1', 'g2'])
    eq(model.log.material, ['m1', 'm2', 'm3'])
    eq(model.log.texture, ['t1'])
    is(viewer.calls.setModel.length, 0)
    eq(inst.setStateCalls, [{ index: 0, value: { kind: 'loading' } }])
  })
})

test('rejection after unmount does not set an error state', async () => {
  const parseModel = pendingParse()
  await withViewerMock({ parseModel }, async () => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    is(parseModel.calls.length, 1)
    inst.unmount()
    parseModel.reject(new Error('late failure'))
    await tick()
    is(inst.setStateCalls.length, 1)
    is(inst.setStateCalls[0].value.kind, 'loading')
  })
})

test('dblclick fits iso and the listener is removed on unmount', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer }) => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    await tick()
    eq(host.listeners.get('dblclick')?.length, 1)
    host.fire('dblclick')
    eq(viewer.calls.fit, ['iso'])
    inst.unmount()
    is(host.listeners.get('dblclick')?.length, 0)
    host.fire('dblclick')
    eq(viewer.calls.fit, ['iso'])
    inst.cleanupAt(1)
    eq(viewer.calls.fit, ['iso'])
  })
})

test('toolbar buttons fit front/top/side/iso and pass through unknown kinds', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer }) => {
    const { inst, host } = makeSurface()
    inst.refs[0].current = host
    inst.runEffects()
    await tick()
    const found = buttons(inst)
    eq(found.length, 6)
    for (const button of found.slice(0, 5)) button.props.onClick()
    eq(viewer.calls.fit, ['fit', 'front', 'top', 'side', 'iso'])
    eq(viewer.calls.screenshot, [])
  })
})

test('screenshot button strips directories, query and hash', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer }) => {
    const { inst, host } = makeSurface({ path: '/deep/models/car.glb?token=abc#frag' })
    inst.refs[0].current = host
    inst.runEffects()
    await tick()
    const shot = buttons(inst).at(-1)
    shot.props.onClick()
    eq(viewer.calls.screenshot, ['car.glb'])
    is(inst.vnode.children[0].children.at(-1).children[0], 't:shot')
  })
})

test('toolbar without a viewer is a no-op', async () => {
  await withViewerMock({ parseModel: resolvedParse(makeModel()) }, async ({ viewer }) => {
    const { inst } = makeSurface({ bytes: null })
    inst.runEffects()
    is(inst.refs[1].current, null)
    for (const button of buttons(inst)) button.props.onClick()
    eq(viewer.calls.fit, [])
    eq(viewer.calls.screenshot, [])
  })
})

test('Uint8Array view is sliced to its own byte range', async () => {
  const parseModel = resolvedParse(makeModel())
  await withViewerMock({ parseModel }, async () => {
    const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]).buffer
    const view = new Uint8Array(backing, 2, 4)
    const { inst, host } = makeSurface({ bytes: view, path: 'part.STEP' })
    inst.refs[0].current = host
    inst.runEffects()
    const passed = parseModel.calls[0].buffer
    ok(passed instanceof ArrayBuffer, 'parseModel receives an ArrayBuffer')
    is(passed.byteLength, 4)
    eq([...new Uint8Array(passed)], [2, 3, 4, 5])
    is(passed === backing, false)
    is(parseModel.calls[0].ext, 'step')
  })
})

test('DataView view is sliced to its own byte range', async () => {
  const parseModel = resolvedParse(makeModel())
  await withViewerMock({ parseModel }, async () => {
    const backing = new Uint8Array([9, 8, 7, 6, 5, 4]).buffer
    const view = new DataView(backing, 1, 3)
    const { inst, host } = makeSurface({ bytes: view })
    inst.refs[0].current = host
    inst.runEffects()
    const passed = parseModel.calls[0].buffer
    is(passed.byteLength, 3)
    eq([...new Uint8Array(passed)], [8, 7, 6])
  })
})

test('ArrayBuffer passes through untouched and a missing path yields ext ""', async () => {
  const parseModel = resolvedParse(makeModel())
  await withViewerMock({ parseModel }, async () => {
    const buffer = new ArrayBuffer(12)
    const { inst, host } = makeSurface({ bytes: buffer, path: null })
    inst.refs[0].current = host
    inst.runEffects()
    is(parseModel.calls[0].buffer, buffer)
    is(parseModel.calls[0].ext, '')
  })
})

test('SidebarBody reads props.customData.buffer and props.path', () => {
  const { React } = makeReact()
  const components = createComponents(React, makeT())
  const buffer = new ArrayBuffer(4)
  const vnode = components.SidebarBody({ customData: { buffer }, path: 'models/part.stl' })
  is(vnode.type, components.ViewerSurface)
  is(vnode.props.bytes, buffer)
  is(vnode.props.path, 'models/part.stl')
  const empty = components.SidebarBody({})
  is(empty.props.bytes, undefined)
  is(empty.props.path, undefined)
  const missingBuffer = components.SidebarBody({ customData: {}, path: 'x' })
  is(missingBuffer.props.bytes, undefined)
})

test('SidebarBody bytes reach the real parseModel through ViewerSurface', async () => {
  const parseModel = resolvedParse(makeModel())
  await withViewerMock({ parseModel }, async () => {
    const { React, mount } = makeReact()
    const components = createComponents(React, makeT())
    const buffer = new ArrayBuffer(6)
    const vnode = components.SidebarBody({ customData: { buffer }, path: 'part.glb' })
    const inst = mount(vnode.type, vnode.props)
    inst.refs[0].current = makeHost()
    inst.runEffects()
    is(parseModel.calls[0].buffer, buffer)
    is(parseModel.calls[0].ext, 'glb')
  })
})

test('NativeBody takes bytes only for kind "bytes" and uses resourceAddress', () => {
  const { React } = makeReact()
  const components = createComponents(React, makeT())
  const data = new ArrayBuffer(2)
  const bytesContent = components.NativeBody({
    content: { kind: 'bytes', data },
    resourceAddress: 'file:///models/a.step',
  })
  is(bytesContent.type, components.ViewerSurface)
  is(bytesContent.props.bytes, data)
  is(bytesContent.props.path, 'file:///models/a.step')

  const urlContent = components.NativeBody({
    content: { kind: 'url', data: 'https://example.invalid/a.glb' },
    resourceAddress: '/a.glb',
  })
  is(urlContent.props.bytes, undefined)
  is(urlContent.props.path, '/a.glb')

  const noContent = components.NativeBody({})
  is(noContent.props.bytes, undefined)
  is(noContent.props.path, undefined)

  const bytesWithoutData = components.NativeBody({ content: { kind: 'bytes' }, resourceAddress: 'x' })
  is(bytesWithoutData.props.bytes, undefined)
  is(bytesWithoutData.props.path, 'x')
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
    console.error(`FAIL test-body › ${failure.name}\n  ${message.split('\n').join('\n  ')}`)
  }
  console.error(`test-body: ${cases.length - failures.length}/${cases.length} cases passed, ${failures.length} failed, ${assertionCount()} assertions`)
  process.exitCode = 1
} else {
  console.log(`test-body: ${cases.length} cases, ${assertionCount()} assertions PASS`)
}
