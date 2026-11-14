# 计数器与 assert 解耦（2026-11-14）

## 位置（实际不是 4 处）
11 个测试脚本都有手写计数器（`let assertions = 0` + `assertions += 1`），共 36 个自增点。其中 10 个是**独立语句**，注释掉对应 assert 后计数照加（行号为改前 HEAD）：
- test-client:61 · test-index:28 · test-limits:47,59 · test-viewer-parse:826
- test-context:61,68,70,79（4 处）· test-plugin:400（`await assert.rejects` 之后）
其余 26 个在 ok/eq/throws 等 helper 体内，同样「注释 assert 行、+1 照加」；台账 N2 的「4 处」是低估，问题覆盖全部 11 套件。

## 改法：B（计数器改成 assert 的旁路）
新增 `scripts/counting-assert.mjs`：Proxy 包住 `node:assert/strict`，断言成功返回后才 `count += 1`；`rejects/doesNotReject` 在 promise resolve 后计数。11 个套件删净 `let assertions` 与 `assertions += 1`，打印改用 `assertionCount()`——没有手写计数器可留。

## 验证（本机）
- 正常：607 条（11 套件逐项与改前一致），gate exit 0
- 注释 test-extof 唯一 assert：607 → 598，gate exit 1
- 注释 test-client:60 的 assert.doesNotThrow（原独立 +1 处）：607 → 606，gate exit 1
- 删 scripts/test-index.mjs：npm test exit 1（Cannot find module），gate 598 / exit 1

被测代码未改。改动：scripts/test-*.mjs、scripts/counting-assert.mjs、scripts/count-assertions.mjs（仅注释）。
