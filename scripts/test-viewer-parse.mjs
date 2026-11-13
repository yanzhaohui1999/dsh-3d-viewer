// Unit tests for the real parser (parseModel) and the framework-free parts of
// ModelViewer. The viewer imports occt-import-js's .wasm, which plain Node
// cannot import; scripts/wasm-loader.mjs teaches Node to read it as a
// Uint8Array (the browser bundle gets the same bytes via esbuild's binary
// loader). Run: npm test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import * as THREE from 'three'

register(new URL('./wasm-loader.mjs', import.meta.url))
const { parseModel, ModelViewer, extOf } = await import('../src/viewer.js')

let assertions = 0
function ok(value, label) {
  assert.ok(value, label)
  assertions += 1
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
  assertions += 1
}
function close(actual, expected, label, epsilon = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: ${actual} != ${expected}`)
  assertions += 1
}
async function rejects(fn, pattern, label) {
  await assert.rejects(fn, pattern, label)
  assertions += 1
}
function throws(fn, pattern, label) {
  assert.throws(fn, pattern, label)
  assertions += 1
}

/** Read a fixture as a real ArrayBuffer (what the host hands the component). */
function readArrayBuffer(url) {
  const bytes = readFileSync(url)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

const STL_PATH = new URL('../samples/cube-10mm.stl', import.meta.url)
const STEP_PATH = new URL('../samples/cube-10mm.step', import.meta.url)

// ---------------------------------------------------------------------------
// GLB fixtures: a single triangle, hand-built to the GLB 2.0 container layout.
// ---------------------------------------------------------------------------
const GLB_JSON_CHUNK = 0x4e4f534a
const GLB_BIN_CHUNK = 0x004e4942

function padded(bytes, fill) {
  const out = new Uint8Array(Math.ceil(bytes.length / 4) * 4)
  out.set(bytes)
  out.fill(fill, bytes.length)
  return out
}

function buildGlb(json, bin) {
  const jsonBytes = padded(new TextEncoder().encode(JSON.stringify(json)), 0x20)
  const binBytes = bin ? padded(bin, 0) : null
  const total = 12 + 8 + jsonBytes.length + (binBytes ? 8 + binBytes.length : 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  out.set([0x67, 0x6c, 0x54, 0x46]) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  let offset = 12
  view.setUint32(offset, jsonBytes.length, true)
  view.setUint32(offset + 4, GLB_JSON_CHUNK, true)
  out.set(jsonBytes, offset + 8)
  offset += 8 + jsonBytes.length
  if (binBytes) {
    view.setUint32(offset, binBytes.length, true)
    view.setUint32(offset + 4, GLB_BIN_CHUNK, true)
    out.set(binBytes, offset + 8)
  }
  return out.buffer
}

const TRIANGLE = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
const GLTF_DOC = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  buffers: [{ byteLength: 36 }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
}
const TRIANGLE_GLB = buildGlb(GLTF_DOC, new Uint8Array(TRIANGLE.buffer.slice(0)))
const TRIANGLE_GLTF = new TextEncoder().encode(JSON.stringify({
  ...GLTF_DOC,
  buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${Buffer.from(TRIANGLE.buffer).toString('base64')}` }],
})).buffer.slice(0)

// glTF mode 0 (POINTS) and mode 1 (LINES) fixtures: three turns them into
// THREE.Points / THREE.LineSegments, so they must not feed the triangle count.
const POINTS = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 1, 1])
const LINES = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0])
function primitiveDoc(mode, count) {
  return {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode }] }],
    buffers: [{ byteLength: count * 12 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: count * 12, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, count, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }],
  }
}
const POINTS_GLB = buildGlb(primitiveDoc(0, 6), new Uint8Array(POINTS.buffer.slice(0)))
const LINES_GLB = buildGlb(primitiveDoc(1, 4), new Uint8Array(LINES.buffer.slice(0)))

// three's FileLoader dispatches a ProgressEvent; Node has no DOM, so the .gltf
// (non-GLB) path needs this tiny shim. The .glb path never touches FileLoader.
globalThis.ProgressEvent = class ProgressEvent {
  constructor(type, init = {}) {
    Object.assign(this, init)
    this.type = type
  }
}

// ---------------------------------------------------------------------------
// parseModel: real STL fixture. CAD formats are Z-up, so the viewer rotates
// them on mount and reports size/center in the file's own space.
// ---------------------------------------------------------------------------
{
  const model = await parseModel(readArrayBuffer(STL_PATH), 'stl')
  eq(model.triangles, 12, 'binary STL cube is 12 triangles')
  eq(model.unit, 'mm', 'STL follows the CAD millimetre convention')
  eq(model.points, 0, 'STL has no point primitives')
  eq(model.segments, 0, 'STL has no line primitives')
  eq(model.zUp, true, 'STL is reported as Z-up')
  eq(model.size.length, 3, 'size has three axes')
  close(model.size[0], 10, 'STL size.x is 10 mm')
  close(model.size[1], 10, 'STL size.y is 10 mm')
  close(model.size[2], 10, 'STL size.z is 10 mm')
  close(model.center.x, 0, 'STL center.x is the origin')
  close(model.center.y, 0, 'STL center.y is the origin')
  close(model.center.z, 0, 'STL center.z is the origin')
  eq(model.group.type, 'Group', 'STL parses into a group')
  eq(model.group.children.length, 1, 'STL group holds one mesh')
  ok(model.center instanceof THREE.Vector3, 'center is a three Vector3')

  const upper = await parseModel(readArrayBuffer(STL_PATH), 'STL')
  eq(upper.triangles, 12, 'extension match is case-insensitive (.STL)')
  eq(upper.zUp, true, '.STL keeps the Z-up flag')

  // ASCII STL takes the same code path; a single triangle is one face.
  const ascii = new TextEncoder().encode([
    'solid t', 'facet normal 0 0 1', 'outer loop',
    'vertex 0 0 0', 'vertex 1 0 0', 'vertex 0 1 0',
    'endloop', 'endfacet', 'endsolid t', '',
  ].join('\n'))
  const asciiModel = await parseModel(ascii.buffer.slice(0), 'stl')
  eq(asciiModel.triangles, 1, 'ASCII STL parses one triangle')
  eq(asciiModel.zUp, true, 'ASCII STL is Z-up too')
  close(asciiModel.size[0], 1, 'ASCII STL size.x')
  close(asciiModel.size[1], 1, 'ASCII STL size.y')
}

// ---------------------------------------------------------------------------
// parseModel: real STEP fixture through the OpenCASCADE wasm, plus the .stp
// alias. First init is the slow path; the wasm stays cached for later calls.
// ---------------------------------------------------------------------------
{
  const step = await parseModel(readArrayBuffer(STEP_PATH), 'step')
  eq(step.triangles, 12, 'STEP cube is tessellated into 12 triangles')
  eq(step.unit, 'mm', 'STEP is reported in millimetres')
  eq(step.zUp, true, 'STEP is reported as Z-up')
  close(step.size[0], 10, 'STEP size.x is 10 mm')
  close(step.size[1], 10, 'STEP size.y is 10 mm')
  close(step.size[2], 10, 'STEP size.z is 10 mm')
  close(step.center.x, 0, 'STEP center.x is the origin')
  eq(step.group.children.length, 1, 'STEP group holds one mesh')
  eq(step.group.children[0].type, 'Mesh', 'STEP group contains a three Mesh')

  const stp = await parseModel(readArrayBuffer(STEP_PATH), 'stp')
  eq(stp.triangles, 12, '.stp alias parses the same STEP file')
  eq(stp.zUp, true, '.stp keeps the Z-up flag')
  const upper = await parseModel(readArrayBuffer(STEP_PATH), 'STEP')
  eq(upper.triangles, 12, 'extension match is case-insensitive (.STEP)')
}

// ---------------------------------------------------------------------------
// parseModel: glTF is Y-up per spec, so zUp must be false; .glb carries its
// buffer in the BIN chunk, .gltf must inline everything as data: URIs.
// ---------------------------------------------------------------------------
{
  const glb = await parseModel(TRIANGLE_GLB, 'glb')
  eq(glb.triangles, 1, 'minimal GLB is one triangle')
  eq(glb.unit, 'm', 'GLB linear distances are metres per the glTF 2.0 spec')
  eq(glb.zUp, false, 'GLB is not rotated (already Y-up)')
  close(glb.size[0], 1, 'GLB size.x')
  close(glb.size[1], 1, 'GLB size.y')
  close(glb.size[2], 0, 'GLB size.z')
  close(glb.center.x, 0.5, 'GLB center.x')
  close(glb.center.y, 0.5, 'GLB center.y')
  close(glb.center.z, 0, 'GLB center.z')
  eq(glb.group.children.length, 1, 'GLB scene holds one mesh')

  const upper = await parseModel(TRIANGLE_GLB, 'GLB')
  eq(upper.triangles, 1, 'extension match is case-insensitive (.GLB)')
  eq(upper.zUp, false, '.GLB stays Y-up')

  const gltf = await parseModel(TRIANGLE_GLTF, 'gltf')
  eq(gltf.triangles, 1, 'JSON glTF with an inline data: buffer parses')
  eq(gltf.unit, 'm', 'JSON glTF is also in metres')
  eq(gltf.zUp, false, 'JSON glTF is not rotated')

  // CAL-06: non-triangle primitives must not be divided by 3. GLTFLoader maps
  // mode 0 to THREE.Points and mode 1 to THREE.LineSegments.
  const cloud = await parseModel(POINTS_GLB, 'glb')
  eq(cloud.triangles, 0, 'POINTS primitive is not reported as triangles')
  eq(cloud.points, 6, 'POINTS primitive reports its six points')
  eq(cloud.segments, 0, 'POINTS primitive reports no line segments')
  close(cloud.size[0], 1, 'POINTS bounding box still reports size')
  const wire = await parseModel(LINES_GLB, 'glb')
  eq(wire.triangles, 0, 'LINES primitive is not reported as triangles')
  eq(wire.points, 0, 'LINES primitive reports no points')
  eq(wire.segments, 2, 'LINES primitive reports two segments')

  // A valid JSON document with no geometry is still "empty" for the viewer.
  const emptyDoc = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], nodes: [],
  })).buffer.slice(0)
  await rejects(() => parseModel(emptyDoc, 'gltf'), /模型为空/, 'valid glTF without geometry is rejected as empty')

  // The self-contained policy is enforced before GLTFLoader can fetch anything.
  const external = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: 'scene.bin', byteLength: 36 }],
  })).buffer.slice(0)
  await rejects(() => parseModel(external, 'gltf'), /内嵌资源/, 'external-buffer glTF is rejected before parsing')
  await rejects(
    () => parseModel(new TextEncoder().encode(JSON.stringify({
      asset: { version: '2.0' },
      images: [{ uri: 'https://example.test/a.png' }],
    })).buffer.slice(0), 'glb'),
    /内嵌资源/,
    'external image in a JSON document renamed to .glb is still rejected',
  )
  await rejects(() => parseModel(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer, 'glb'), /./, 'garbage GLB is rejected by GLTFLoader')
}

// ---------------------------------------------------------------------------
// parseModel: negative / boundary paths.
// ---------------------------------------------------------------------------
{
  await rejects(() => parseModel(new Uint8Array(0), 'obj'), /不支持的格式 \.obj/, 'unknown extension is rejected')
  await rejects(() => parseModel(new Uint8Array(0), 'OBJ'), /不支持的格式 \.obj/, 'unknown extension is lowercased in the message')
  await rejects(() => parseModel(new Uint8Array(0), ''), /不支持的格式 \./, 'missing extension is rejected')
  await rejects(() => parseModel(new Uint8Array(0), undefined), /不支持的格式 \./, 'undefined extension is rejected')

  // Zero-triangle binary STL: structurally valid, but there is nothing to show.
  const emptyStl = new ArrayBuffer(84)
  new DataView(emptyStl).setUint32(80, 0, true)
  await rejects(() => parseModel(emptyStl, 'stl'), /模型为空/, 'zero-triangle STL is rejected as empty')

  // The size cap is checked before any decode; a fake byteLength avoids
  // allocating 64 MiB just to prove the guard runs first.
  const oversize = { byteLength: 64 * 1024 * 1024 + 1 }
  await rejects(() => parseModel(oversize, 'stl'), /文件过大/, 'oversized STL is rejected before parsing')
  await rejects(() => parseModel(oversize, 'glb'), /文件过大/, 'oversized GLB is rejected before parsing')
  await rejects(() => parseModel(oversize, 'obj'), /不支持的格式/, 'unknown extension reports the format error, not the size cap')

  // extOf is re-exported from viewer.js for existing importers.
  eq(extOf('a/b/cube.STL?download=1#x'), 'stl', 'viewer re-exports extOf')
  eq(extOf('no-extension'), '', 'extOf returns an empty extension when there is none')
}

// ---------------------------------------------------------------------------
// ModelViewer: framework-free methods. The constructor needs WebGL, so drive
// Object.create(ModelViewer.prototype) with hand-built fields instead.
// ---------------------------------------------------------------------------
let rafSeq = 0
const rafCallbacks = []
const cancelledRafs = []
globalThis.requestAnimationFrame = (callback) => {
  rafCallbacks.push(callback)
  rafSeq += 1
  return rafSeq
}
globalThis.cancelAnimationFrame = (id) => {
  cancelledRafs.push(id)
}
function resetRaf() {
  rafSeq = 0
  rafCallbacks.length = 0
  cancelledRafs.length = 0
}

function withDocument(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'document')
  const previous = globalThis.document
  if (value === undefined) delete globalThis.document
  else globalThis.document = value
  try {
    return fn()
  } finally {
    if (had) globalThis.document = previous
    else delete globalThis.document
  }
}

function withWindow(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window')
  const previous = globalThis.window
  if (value === undefined) delete globalThis.window
  else globalThis.window = value
  try {
    return fn()
  } finally {
    if (had) globalThis.window = previous
    else delete globalThis.window
  }
}

function withSilencedWarn(fn) {
  const original = console.warn
  const calls = []
  console.warn = (...args) => calls.push(args)
  try {
    fn()
  } finally {
    console.warn = original
  }
  return calls
}

function makeViewer(overrides = {}) {
  const viewer = Object.create(ModelViewer.prototype)
  viewer.container = { clientWidth: 800, clientHeight: 400 }
  viewer.disposed = false
  viewer.contextLost = false
  viewer.raf = 0
  viewer.needsRender = false
  viewer.radius = 1
  viewer.model = null
  return Object.assign(viewer, overrides)
}

{
  // isVisible: no document (Node/worker) counts as visible; only 'hidden' is not.
  eq(makeViewer().isVisible(), true, 'isVisible without a document is true')
  withDocument({ visibilityState: 'hidden' }, () => {
    eq(makeViewer().isVisible(), false, 'hidden document is not visible')
  })
  withDocument({ visibilityState: 'visible' }, () => {
    eq(makeViewer().isVisible(), true, 'visible document is visible')
  })
  withDocument({ visibilityState: 'prerender' }, () => {
    eq(makeViewer().isVisible(), true, 'only "hidden" suppresses rendering')
  })
}

{
  // startLoop: at most one rAF in flight, and never while hidden/lost/disposed.
  resetRaf()
  const viewer = makeViewer()
  viewer.startLoop()
  eq(viewer.raf, 1, 'startLoop schedules a frame and records its id')
  eq(rafSeq, 1, 'startLoop schedules exactly one frame')

  viewer.startLoop()
  eq(rafSeq, 1, 'startLoop is a no-op while a frame is already scheduled')

  const disposed = makeViewer({ disposed: true })
  disposed.startLoop()
  eq(disposed.raf, 0, 'disposed viewer does not schedule frames')

  const lost = makeViewer({ contextLost: true })
  lost.startLoop()
  eq(lost.raf, 0, 'viewer with a lost context does not schedule frames')

  withDocument({ visibilityState: 'hidden' }, () => {
    const hidden = makeViewer()
    hidden.startLoop()
    eq(hidden.raf, 0, 'hidden tab does not schedule frames')
  })

  // stopLoop: cancel only when something is actually scheduled.
  resetRaf()
  const idle = makeViewer()
  idle.stopLoop()
  eq(cancelledRafs.length, 0, 'stopLoop without a scheduled frame does nothing')
  idle.raf = 7
  idle.stopLoop()
  eq(cancelledRafs, [7], 'stopLoop cancels the pending frame')
  eq(idle.raf, 0, 'stopLoop clears the frame id')

  // requestRender: dirty flag + wake the loop.
  const waking = makeViewer()
  let wakeups = 0
  waking.startLoop = () => { wakeups += 1 }
  waking.requestRender()
  eq(waking.needsRender, true, 'requestRender marks the scene dirty')
  eq(wakeups, 1, 'requestRender wakes the render loop')

  // onVisibilityChange: visible wakes, hidden stops.
  const shown = makeViewer()
  let shownWakeups = 0
  shown.startLoop = () => { shownWakeups += 1 }
  withDocument({ visibilityState: 'visible' }, () => shown.onVisibilityChange())
  eq(shownWakeups, 1, 'becoming visible requests a render')
  eq(shown.needsRender, true, 'becoming visible marks the scene dirty')

  resetRaf()
  const hiddenAgain = makeViewer({ raf: 3 })
  withDocument({ visibilityState: 'hidden' }, () => hiddenAgain.onVisibilityChange())
  eq(hiddenAgain.raf, 0, 'becoming hidden stops the loop')
  eq(cancelledRafs, [3], 'becoming hidden cancels the pending frame')

  // Context loss/restore.
  resetRaf()
  const lostViewer = makeViewer({ raf: 4 })
  lostViewer.onContextLost()
  eq(lostViewer.contextLost, true, 'onContextLost records the lost context')
  eq(lostViewer.raf, 0, 'onContextLost stops the loop')

  const disposedRestore = makeViewer({ disposed: true, contextLost: true })
  let rebuilt = 0
  disposedRestore.rebuildRenderer = () => { rebuilt += 1 }
  disposedRestore.onContextRestored()
  eq(rebuilt, 0, 'onContextRestored does nothing after dispose')

  const restored = makeViewer({ contextLost: true })
  const restoreCalls = []
  restored.rebuildRenderer = () => restoreCalls.push('rebuild')
  restored.restoreModel = () => restoreCalls.push('restore')
  restored.requestRender = () => restoreCalls.push('render')
  restored.onContextRestored()
  eq(restored.contextLost, false, 'onContextRestored clears the lost flag')
  eq(restoreCalls, ['rebuild', 'restore', 'render'], 'onContextRestored rebuilds, restores and renders')

  const failing = makeViewer({ contextLost: true })
  failing.rebuildRenderer = () => { throw new Error('no GPU') }
  let restoredCalls = 0
  failing.restoreModel = () => { restoredCalls += 1 }
  const warnings = withSilencedWarn(() => failing.onContextRestored())
  eq(failing.contextLost, true, 'a failed rebuild keeps the context marked lost')
  eq(restoredCalls, 0, 'a failed rebuild does not try to restore the model')
  eq(warnings.length, 1, 'a failed rebuild is warned, not thrown')
}

{
  // rebuildRenderer: swap renderer + controls, keep camera target, reinstall
  // the context listeners on the new canvas.
  const calls = []
  const oldCanvas = {
    parentNode: { replaceWith: () => calls.push('parent.replace') },
    replaceWith: (node) => calls.push(['replace', node]),
  }
  const newCanvas = {
    addEventListener(type, fn) { calls.push(['listen', type, typeof fn]) },
    removeEventListener() {},
  }
  const newRenderer = { domElement: newCanvas, dispose() {} }
  const viewer = makeViewer({
    renderer: { domElement: oldCanvas, dispose: () => calls.push('old.dispose') },
    container: { appendChild: (node) => calls.push(['append', node]) },
    stopContextRecovery: () => calls.push('detach.recovery'),
    controls: {
      target: { clone: () => ({ kind: 'camera-target' }) },
      removeEventListener: (type) => calls.push(['controls.remove', type]),
      dispose: () => calls.push('controls.dispose'),
      update: () => calls.push('controls.update'),
    },
    createRenderer: () => newRenderer,
  })
  const newControls = {
    target: { copy: (target) => calls.push(['copy', target]) },
    update: () => calls.push('controls.update'),
  }
  viewer.createControls = (dom) => {
    calls.push(['createControls', dom])
    return newControls
  }
  viewer.applyFrustum = () => calls.push('frustum')
  viewer.rebuildRenderer()

  ok(calls.some((entry) => entry[0] === 'replace' && entry[1] === newCanvas), 'old canvas is replaced with the new one')
  eq(calls.includes('detach.recovery'), true, 'old context-recovery listeners are detached')
  eq(calls.includes('old.dispose'), true, 'old renderer is disposed')
  eq(viewer.renderer, newRenderer, 'the new renderer becomes the active one')
  eq(typeof viewer.stopContextRecovery, 'function', 'context recovery is reinstalled for the new canvas')
  const listenTypes = calls.filter((entry) => entry[0] === 'listen').map((entry) => entry[1])
  eq(listenTypes.includes('webglcontextlost'), true, 'new canvas gets a context-lost listener')
  eq(listenTypes.includes('webglcontextrestored'), true, 'new canvas gets a context-restored listener')
  eq(calls.includes('controls.dispose'), true, 'old controls are disposed')
  eq(calls.some((entry) => entry[0] === 'createControls' && entry[1] === newCanvas), true, 'controls are recreated against the new canvas')
  eq(calls.some((entry) => entry[0] === 'copy' && entry[1].kind === 'camera-target'), true, 'camera target is preserved')
  eq(calls.filter((entry) => entry === 'controls.update').length, 1, 'controls update once after recreation')
  eq(calls.includes('frustum'), true, 'frustum is reapplied after rebuilding')

  // Detached canvas branch: no parent, so it is appended to the container.
  const detachedCalls = []
  const detachedOld = { parentNode: null }
  const detachedNew = { addEventListener() {}, removeEventListener() {} }
  const detached = makeViewer({
    renderer: { domElement: detachedOld, dispose() {} },
    container: { appendChild: (node) => detachedCalls.push(node) },
    stopContextRecovery: () => {},
    controls: {
      target: { clone: () => ({}) },
      removeEventListener() {},
      dispose() {},
      update() {},
    },
  })
  detached.createRenderer = () => ({ domElement: detachedNew, dispose() {} })
  detached.createControls = () => ({ target: { copy() {}, update() {} }, update() {} })
  detached.applyFrustum = () => {}
  detached.rebuildRenderer()
  eq(detachedCalls, [detachedNew], 'a detached old canvas appends the new one instead of replacing')
}

{
  // restoreModel / clearModel / attachModel.
  const calls = []
  const noModel = makeViewer()
  noModel.restoreModel()
  eq(calls.length, 0, 'restoreModel without a model is a no-op')

  const model = { group: { name: 'group' }, zUp: true }
  const restored = makeViewer({
    model,
    root: { clear: () => calls.push('clear') },
  })
  restored.attachModel = (input) => { calls.push(['attach', input]) }
  restored.applyFrustum = () => calls.push('frustum')
  restored.restoreModel()
  eq(calls, ['clear', ['attach', model], 'frustum'], 'restoreModel reattaches the model and reframes it')

  const noClear = makeViewer()
  noClear.clearModel()
  eq(noClear.model, null, 'clearModel without a model leaves the field null')
  eq(typeof noClear.clearModel, 'function', 'clearModel is safe to call on an empty viewer')

  const disposedResources = []
  const previous = {
    group: {
      traverse(callback) { callback(this) },
      geometry: { dispose: () => disposedResources.push('geometry') },
      material: { dispose: () => disposedResources.push('material') },
    },
  }
  const cleared = makeViewer({
    model: previous,
    root: { clear: () => disposedResources.push('root.clear') },
    requestRender: () => disposedResources.push('render'),
  })
  cleared.clearModel()
  eq(cleared.model, null, 'clearModel drops the model reference')
  eq(disposedResources.includes('root.clear'), true, 'clearModel clears the root group')
  eq(disposedResources.includes('geometry'), true, 'clearModel disposes geometry')
  eq(disposedResources.includes('material'), true, 'clearModel disposes materials')
  eq(disposedResources.includes('render'), true, 'clearModel requests a render')

  const root = new THREE.Group()
  const attach = makeViewer({ root })
  const zUp = attach.attachModel({ group: new THREE.Group(), zUp: true })
  close(zUp.rotation.x, -Math.PI / 2, 'Z-up models are rotated -90 degrees about X')
  eq(attach.root.children.includes(zUp), true, 'the wrapper is added to the root group')
  const yUp = attach.attachModel({ group: new THREE.Group(), zUp: false })
  eq(yUp.rotation.x, 0, 'Y-up models are not rotated')
  eq(yUp.children.length, 1, 'the wrapper contains the model group')
}

{
  // loop: render only when dirty or the controls moved, then go idle.
  const idle = makeViewer({
    controls: { update: () => false },
    renderer: { render: () => { throw new Error('idle loop must not render') } },
  })
  resetRaf()
  idle.loop()
  eq(idle.raf, 0, 'an idle loop does not schedule another frame')

  let renders = 0
  const dirty = makeViewer({
    needsRender: true,
    controls: { update: () => false },
    renderer: { render: () => { renders += 1 } },
  })
  dirty.loop()
  eq(renders, 1, 'a dirty loop renders once')
  eq(dirty.needsRender, false, 'rendering clears the dirty flag')
  eq(dirty.raf, 0, 'a one-shot render goes idle afterwards')

  resetRaf()
  const moving = makeViewer({
    controls: { update: () => true },
    renderer: { render: () => { renders += 1 } },
  })
  moving.loop()
  eq(moving.raf, 1, 'moving controls keep the loop alive')
  eq(renders, 2, 'moving controls render a frame')

  const stopped = makeViewer({
    disposed: true,
    raf: 9,
    controls: { update: () => true },
    renderer: { render: () => { throw new Error('disposed loop must not render') } },
  })
  stopped.loop()
  eq(stopped.raf, 0, 'a disposed loop schedules nothing')

  withDocument({ visibilityState: 'hidden' }, () => {
    const hidden = makeViewer({
      raf: 9,
      controls: { update: () => true },
      renderer: { render: () => { throw new Error('hidden loop must not render') } },
    })
    hidden.loop()
    eq(hidden.raf, 0, 'a hidden loop schedules nothing')
  })
}

{
  // resize / applyFrustum.
  const lost = makeViewer({
    contextLost: true,
    renderer: { setSize: () => { throw new Error('lost context must not resize') } },
  })
  lost.resize()
  eq(lost.contextLost, true, 'resize on a lost context is a no-op')

  const resized = makeViewer()
  const sizeCalls = []
  resized.renderer = { setSize: (...args) => sizeCalls.push(args) }
  resized.applyFrustum = () => sizeCalls.push('frustum')
  resized.requestRender = () => sizeCalls.push('render')
  resized.resize()
  eq(sizeCalls[0], [800, 400, false], 'resize forwards the container size')
  eq(sizeCalls.includes('frustum'), true, 'resize reapplies the frustum')
  eq(sizeCalls.includes('render'), true, 'resize requests a render')

  const empty = makeViewer({ container: { clientWidth: 0, clientHeight: 0 } })
  const emptySizes = []
  empty.renderer = { setSize: (...args) => emptySizes.push(args) }
  empty.applyFrustum = () => {}
  empty.requestRender = () => {}
  empty.resize()
  eq(emptySizes[0], [1, 1, false], 'zero-sized containers fall back to 1x1')

  function cameraFake() {
    return {
      projectionUpdates: 0,
      updateProjectionMatrix() { this.projectionUpdates += 1 },
    }
  }
  const framed = makeViewer({ radius: 2, camera: cameraFake() })
  framed.applyFrustum()
  close(framed.camera.left, -4, 'frustum left follows radius and aspect')
  close(framed.camera.right, 4, 'frustum right follows radius and aspect')
  close(framed.camera.top, 2, 'frustum top follows radius')
  close(framed.camera.bottom, -2, 'frustum bottom follows radius')
  eq(framed.camera.projectionUpdates, 1, 'applyFrustum updates the projection')

  const defaultRadius = makeViewer({ radius: 0, camera: cameraFake() })
  defaultRadius.applyFrustum()
  close(defaultRadius.camera.top, 1, 'a zero radius falls back to 1')
}

{
  // setModel: real three.js Box3 pass, wrapper rotation, camera framing.
  const viewer = makeViewer()
  viewer.root = new THREE.Group()
  viewer.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000)
  let controlUpdates = 0
  viewer.controls = { target: new THREE.Vector3(), update: () => { controlUpdates += 1 } }
  let frustumCalls = 0
  viewer.applyFrustum = () => { frustumCalls += 1 }
  let renderRequests = 0
  viewer.requestRender = () => { renderRequests += 1 }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  const model = { group: new THREE.Group(), zUp: true, triangles: 1, size: [1, 1, 0] }
  model.group.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))

  viewer.setModel(model)
  eq(viewer.model, model, 'setModel stores the parsed model')
  eq(viewer.root.children.length, 1, 'setModel attaches one wrapper')
  close(viewer.root.children[0].rotation.x, -Math.PI / 2, 'setModel applies the Z-up rotation')
  eq(viewer.root.children[0].children[0], model.group, 'the wrapper holds the model group')
  close(viewer.radius, 0.8, 'setModel computes the framing radius from the world box')
  eq(frustumCalls, 1, 'setModel applies the frustum before fitting')
  eq(controlUpdates, 1, 'setModel fits the camera once')
  eq(renderRequests, 2, 'setModel requests a render (fit + explicit)')
  eq(viewer.camera.up.toArray(), [0, 1, 0], 'setModel frames with the iso preset up vector')
  close(viewer.camera.position.distanceTo(viewer.worldCenter), 3.2, 'iso camera sits 4x the radius away')
  close(viewer.camera.near, 3.2 / 1000, 'near plane scales with the camera distance')
  close(viewer.camera.far, 3.2 * 4 + 0.8 * 4, 'far plane covers the model with margin')

  // Replacing a model disposes the previous one through clearModel.
  const disposed = []
  viewer.root = new THREE.Group()
  viewer.model = {
    group: {
      traverse(callback) { callback(this) },
      geometry: { dispose: () => disposed.push('geometry') },
    },
  }
  const replacement = { group: new THREE.Group(), zUp: false }
  viewer.setModel(replacement)
  eq(disposed.includes('geometry'), true, 'setModel disposes the previous model')
  eq(viewer.model, replacement, 'the replacement model becomes active')
}

{
  // fit: presets, fallback, and the no-model guard.
  const empty = makeViewer()
  empty.fit('front')
  eq(true, true, 'fit without a model returns quietly')

  function fitViewer() {
    const viewer = makeViewer({
      model: { group: new THREE.Group(), zUp: false },
      radius: 2,
      worldCenter: new THREE.Vector3(1, 2, 3),
      camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000),
      controls: { target: new THREE.Vector3(), update: () => { viewer.controlUpdates = (viewer.controlUpdates || 0) + 1 } },
      requestRender: () => { viewer.renderRequests = (viewer.renderRequests || 0) + 1 },
    })
    return viewer
  }

  const front = fitViewer()
  front.fit('front')
  eq(front.camera.up.toArray(), [0, 1, 0], 'front preset faces +Z with Y up')
  close(front.camera.position.z, 11, 'front camera distance is 4x the radius')
  close(front.camera.near, 0.008, 'front near plane follows clipPlanesFor')
  close(front.camera.far, 40, 'front far plane follows clipPlanesFor')
  eq(front.controls.target.toArray(), [1, 2, 3], 'fit targets the model centre')
  eq(front.controlUpdates, 1, 'fit updates the controls')
  eq(front.renderRequests, 1, 'fit requests a render')

  const top = fitViewer()
  top.fit('top')
  eq(top.camera.up.toArray(), [0, 0, -1], 'top preset looks down with -Z up')
  close(top.camera.position.y, 10, 'top camera sits above the model centre')

  const side = fitViewer()
  side.fit('side')
  eq(side.camera.up.toArray(), [0, 1, 0], 'side preset keeps Y up')
  close(side.camera.position.x, 9, 'side camera sits on +X')

  const unknown = fitViewer()
  unknown.fit('bogus')
  const isoDirection = new THREE.Vector3(0.62, 0.72, 0.55).normalize()
  const actualDirection = unknown.camera.position.clone().sub(unknown.worldCenter).normalize()
  close(actualDirection.x, isoDirection.x, 'unknown preset falls back to iso (x)')
  close(actualDirection.y, isoDirection.y, 'unknown preset falls back to iso (y)')
  close(actualDirection.z, isoDirection.z, 'unknown preset falls back to iso (z)')
}

{
  // screenshot: renders, converts the canvas and triggers a download.
  const calls = []
  const anchor = {
    href: '',
    download: '',
    click() { calls.push(['click', this.download]) },
  }
  const viewer = makeViewer({
    renderer: {
      render: (scene, camera) => calls.push(['render', scene, camera]),
      domElement: { toDataURL: (type) => { calls.push(['toDataURL', type]); return 'data:image/png;base64,AA' } },
    },
  })
  withDocument({ createElement: (tag) => { calls.push(['createElement', tag]); return anchor } }, () => {
    viewer.screenshot()
  })
  eq(calls.filter((entry) => entry[0] === 'render').length, 1, 'screenshot renders the current scene')
  eq(calls.some((entry) => entry[0] === 'toDataURL' && entry[1] === 'image/png'), true, 'screenshot exports PNG')
  eq(calls.some((entry) => entry[0] === 'createElement' && entry[1] === 'a'), true, 'screenshot uses an anchor download')
  eq(anchor.download, 'model.png', 'screenshot defaults to model.png')
  eq(anchor.href, 'data:image/png;base64,AA', 'screenshot sets the data URL as href')
  eq(calls.filter((entry) => entry[0] === 'click').length, 1, 'screenshot clicks the anchor once')

  withDocument({ createElement: () => anchor }, () => viewer.screenshot('part'))
  eq(anchor.download, 'part.png', 'screenshot honors a custom name')
}

{
  // dispose: tear down listeners, loop, model and GL resources; idempotent.
  const calls = []
  const viewer = makeViewer({
    stopContextRecovery: () => calls.push('detach.recovery'),
    controls: {
      removeEventListener: (type) => calls.push(['controls.remove', type]),
      dispose: () => calls.push('controls.dispose'),
    },
    ro: { disconnect: () => calls.push('resizeObserver.disconnect') },
    renderer: {
      dispose: () => calls.push('renderer.dispose'),
      domElement: { remove: () => calls.push('canvas.remove') },
    },
    clearModel: () => calls.push('clearModel'),
  })
  withDocument({ removeEventListener: (type) => calls.push(['document.remove', type]) }, () => {
    withWindow({ removeEventListener: (type) => calls.push(['window.remove', type]) }, () => {
      viewer.dispose()
    })
  })
  eq(viewer.disposed, true, 'dispose marks the viewer disposed')
  eq(calls.includes('detach.recovery'), true, 'dispose detaches context recovery')
  eq(calls.includes('controls.dispose'), true, 'dispose releases the controls')
  eq(calls.includes('resizeObserver.disconnect'), true, 'dispose disconnects the resize observer')
  eq(calls.includes('clearModel'), true, 'dispose clears the model')
  eq(calls.includes('renderer.dispose'), true, 'dispose releases the renderer')
  eq(calls.includes('canvas.remove'), true, 'dispose removes the canvas from the DOM')
  eq(calls.some((entry) => entry[0] === 'document.remove' && entry[1] === 'visibilitychange'), true, 'dispose removes the visibility listener')
  eq(calls.some((entry) => entry[0] === 'window.remove' && entry[1] === 'resize'), true, 'dispose removes the window resize listener')
  eq(calls.some((entry) => entry[0] === 'controls.remove' && entry[1] === 'change'), true, 'dispose removes the controls change listener')

  assert.doesNotThrow(() => {
    withDocument({ removeEventListener() {} }, () => {
      withWindow({ removeEventListener() {} }, () => viewer.dispose())
    })
  }, 'dispose is safe to call twice')
  assertions += 1
}

console.log(`test-viewer-parse: ${assertions} assertions PASS`)
