// Test-only Node loader: expose a `.wasm` file as a module whose default export
// is a Uint8Array of its bytes. In the browser bundle esbuild does this with
// `--loader:.wasm=binary`; plain Node has no such loader, so the tests register
// this hook before importing ../src/viewer.js.
//
// This is test infrastructure (not part of the published package).
import { fileURLToPath } from 'node:url'

export async function load(url, context, nextLoad) {
  if (url.endsWith('.wasm')) {
    const p = fileURLToPath(url)
    return {
      format: 'module',
      shortCircuit: true,
      source: `import { readFileSync } from 'node:fs';\nexport default new Uint8Array(readFileSync(${JSON.stringify(p)}));\n`,
    }
  }
  return nextLoad(url, context)
}
