# Changelog

本项目遵循 [Conventional Commits](https://www.conventionalcommits.org/),版本号遵循 SemVer。

## [0.2.1] - 2026-11-13

### 修复

- **体积上限文案用二进制单位**：`formatBytes` 按 1024 折算却印 `MB` / `KB`，68,157,440 B 报
  「65 MB」（实为 65.0 MiB = 68.2 MB，低报 4.6%）；改印 `MiB` / `KiB`，错误信息仍带精确字节数。
- **尺寸读数按来源标单位**：glTF 2.0 规范的线性单位是**米**，旧面板一律印 `mm`（1 unit 的模型
  差 1000 倍）；现在 STEP / STL 印 `mm`、GLB / GLTF 印 `m`，数值不做换算。README 里
  「glTF 规范没有单位」的错误说明同步修正。
- **点云 / 线框不再按三角面计数**：`parseModel` 只把 `THREE.Mesh`（三角形图元）计入三角面，
  点云与线框分别计点数 / 线段数并在状态行追加显示；glTF `mode:0` 的 6 个点不再报「2 三角面」。

## [0.2.0] - 2026-11-12

### 变更（破坏性）

- **npm 包名改为 `@yanzhaohui1999/dsh-3d-viewer`**：原名 `dsh-3d-viewer` 已被他人发布
  （0.2.2 / niaobu），继续发布/安装会拿到别人的代码。插件运行时 id 仍是 `dsh-3d-viewer`，
  本地 `dsh plugin add .` 不受影响；用 `link:` 依赖的本地 profile 需同步 dependency key
  （见 README「包名」）。
- `peerDependencies.dsh-better-sidebar` 从 `>=0.19.0` 收紧为 `>=0.28.0 <0.29.0`：
  0.24.1 在 DSH 0.2.1 上会停在 `pending (waiting for service: webRuntime)`。

### 新增

- `engines.dsh`（`>=0.2.1-rc.3 <0.3.0-0`）与 `engines.node`（`>=22`）：DSH 运行时会据此判兼容；
  之前没有门槛，任意宿主都装得上。
- `npm run check:compat`：断言上面三项元数据（可选 `DSH_APP_BOOT` 做运行时探针）。
- `npm run build:check`：用 esbuild 把 `src/` 重打到临时文件，与已提交的 `lib/client.js`
  逐字节比对，挡住「src 改了没重建、测试全绿、用户拿到旧 bundle」。
  CI 加跑这一条与 `scripts/verify-step.mjs samples/cube-10mm.step`。

## [0.1.0] - 2026-11-08

首个版本:在 DSH 侧栏里打开 STEP / STP / STL / GLB / GLTF 模型。

### 新增

- **侧栏 3D 预览**:装了 `dsh-better-sidebar` 时在文件树里用 `registerFileViewer` 打开模型;没装时降级到 DSH 原生文档预览(`documentPreviews` + `sidebar.right.tab.document`),同一套渲染器,两路都包在 `try/catch` 里软降级。
- **格式支持**:STEP/STP 用 `occt-import-js`(OpenCASCADE WASM)在浏览器内转网格,wasm 内联进 `lib/client.js`,运行时不需要额外请求;STL 与 GLB/GLTF 前端直接解析。
- **视图操作**:左键旋转、滚轮缩放、右键平移、双击复位;工具条「适配 / 前 / 顶 / 侧 / 等轴」正交投影与 PNG 截图;底部读数给三角面数与包围盒(mm)。
- **中英文案**:工具栏、状态行、插件标题与空文件 / 不支持 WebGL 提示随宿主 locale;没有宿主时按浏览器语言回退。
- **WebGL 上下文恢复**:上下文丢失时取消默认行为,恢复后重建渲染器并重新挂载模型,画布不停在黑屏。
- **样例与验收脚本**:10 mm 立方体 STEP/STL 样例,Node 侧 STEP 包围盒验收、无头浏览器解析 / 端到端渲染 / STL 与 GLB 真文件验收。

### 修复

- **WebGL 不可用时停在「解析中…」**:渲染器构造包 `try/catch`,面板显示「当前环境不支持 WebGL」。
- **扩展名带查询串时认不出**:`extOf` 先剥离 `?query` / `#hash` 再匹配,并移到无依赖的 `src/format.js` 供 Node 单测直接 import。
- **资源不释放**:卸载时遍历材质贴图(`map` / `normalMap` 等)逐个释放;解析完成时组件已卸载则释放刚建好的模型。
- **渲染常开**:改为按需渲染 —— 隐藏标签页停止、无阻尼变化时停循环、交互 / 缩放 / 尺寸变化时唤醒。
- **`.gltf` 可请求任意外部地址**:解析前预扫描 `buffers` / `images` / `shaders` 的 `uri`,非 `data:` URI 直接拒绝;GLB 改为按内容判定,不受影响。
- **小件缩放看不清**:相机 `near` 按模型尺寸自适应;文件大小上限覆盖 GLB。
- **构建依赖不在 devDependencies**:`esbuild` / `three` / `occt-import-js` 钉进 `devDependencies`,版本锁定,构建只调本地 esbuild。
- **文案散落在组件里**:工具栏与状态行文案进 `locale/{zh,en}.json`,解析器错误信息仍是中文诊断文本(见 README「限制」)。

### 文档

- 补 MIT `LICENSE`,去掉 `private`,补 `repository` / `homepage` / `bugs` / `keywords` 与 README 动机段。
- README 记录原生降级注册实测结果:无 better-sidebar 的干净 profile 里 `documentPreviews` + `slots` 两路注册成功、无告警;该实例未登录,取字节与画面仍未真跑。
- 补「第三方组件与许可」:three.js(MIT)、occt-import-js(LGPL-2.1)、OpenCASCADE Technology(LGPL-2.1 with OCCT exception);`licenses/` 随包分发三份原文,OCCT 例外条款逐字收录。
