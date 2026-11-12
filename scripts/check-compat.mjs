#!/usr/bin/env node
/**
 * check-compat.mjs —— DSH 兼容性元数据门禁（3d-viewer 专用，零依赖）
 *
 * 为什么单独一条：三个插件共用的 `check-plugin-manifest.mjs` 只查 `package.json#dsh`
 * 的形状与文件存在性，**不查 `engines` / `peerDependencies`**；而 DSH 运行时真正读的是
 * `engines.dsh`（有它时 peer 被忽略）—— 缺了它，`evaluatePluginCompatibility()` 对任意宿主
 * 都返回 undefined（判兼容），0.1.0 也能装进 0.3.0。
 *
 * 这条门禁锁三件事：
 *   1) `engines.dsh` 存在且是本仓声明的区间（`>=0.2.1-rc.3 <0.3.0-0`）；
 *   2) `engines.node` 存在（构建脚本用 import.meta.dirname，需要 Node ≥ 20.11，本仓取 22）；
 *   3) peer `dsh-better-sidebar` 收在 README 实测可用的 0.28.x —— 旧值 `>=0.19.0` 会把
 *      0.24.1 也放进来，而 0.24.1 在 DSH 0.2.1 上会停在 pending (waiting for service)。
 *
 * 有 DSH 安装时可以再加一层运行时探针：`DSH_APP_BOOT=/path/to/dsh-app-boot/lib/index.js`。
 * 用法：node scripts/check-compat.mjs
 * 退出码：0 = 通过；1 = 有漏项。
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const problems = []
const bad = (m) => problems.push(m)

const DSH_RANGE = '>=0.2.1-rc.3 <0.3.0-0'
const SIDEBAR_RANGE = '>=0.28.0 <0.29.0'

if (typeof pkg.engines?.dsh !== 'string' || pkg.engines.dsh !== DSH_RANGE) {
  bad(`engines.dsh 应为 ${JSON.stringify(DSH_RANGE)}，实际 ${JSON.stringify(pkg.engines?.dsh ?? null)}`)
}
if (typeof pkg.engines?.node !== 'string' || pkg.engines.node.trim() === '') {
  bad('engines.node 缺失（构建脚本需要 Node ≥ 20.11，本仓声明 >=22）')
}
const sidebar = pkg.peerDependencies?.['dsh-better-sidebar']
if (sidebar !== SIDEBAR_RANGE) {
  bad(`peerDependencies.dsh-better-sidebar 应为 ${JSON.stringify(SIDEBAR_RANGE)}（README 实测 0.28.x），实际 ${JSON.stringify(sidebar ?? null)}`)
}
if (pkg.name === 'dsh-3d-viewer') {
  bad('npm 包名 dsh-3d-viewer 已被他人占用（0.2.2 / niaobu）：必须用 scoped 名，见 README「包名」')
}

// cordis patch 的 `name:` 是模块说明符，必须与 npm 包名一致；只改 package.json 不改这里，
// 装完会在 profile 里解析不到插件（id 可以不变，name 不行）。
try {
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  const names = [...patch.matchAll(/^\s*name:\s*['"]?([^'"\s]+)['"]?/gm)].map((m) => m[1])
  if (!names.includes(pkg.name)) {
    bad(`cordis.patch.yml 的 name 里没有 ${JSON.stringify(pkg.name)}（找到 ${JSON.stringify(names)}）：模块说明符必须跟包名一致`)
  }
} catch (err) {
  bad(`读不到 cordis.patch.yml：${err.message}`)
}

const appBoot = process.env.DSH_APP_BOOT
if (appBoot) {
  try {
    const { evaluatePluginCompatibility } = await import(appBoot)
    const wrong = evaluatePluginCompatibility(pkg, {}, '0.1.0')
    if (wrong === undefined) bad('运行时探针：0.1.0 也被判兼容 —— engines.dsh 没生效')
    const right = evaluatePluginCompatibility(pkg, {}, '0.2.1-rc.3')
    if (right !== undefined) bad(`运行时探针：0.2.1-rc.3 被判不兼容（${JSON.stringify(right.requirements)}）`)
  } catch (err) {
    bad(`运行时探针失败：${err.message}`)
  }
}

if (problems.length) {
  for (const p of problems) console.error(`✗ ${p}`)
  process.exit(1)
}
console.log('✓ 兼容性元数据通过（engines.dsh / engines.node / better-sidebar peer / scoped name / cordis patch name）')
