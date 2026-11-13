# 本地 profile 旧依赖 key 扫描（2026-11-13）

> 背景：v0.2.0 起 npm 包名是 `@yanzhaohui1999/dsh-3d-viewer`，插件运行时 id 仍是
> `dsh-3d-viewer`。用 `link:` 依赖的本地 profile 若还写着旧 **dependency key**，
> 下次 `pnpm install` / `dsh plugin add` 会把它当成另一个包，装出来的 bundle 名
> 与真正包名对不上。
>
> 本页只读扫描 `~/.dsh/profiles/*/`（`package.json`、`pnpm-lock.yaml`、
> `cordis.patch.yml`、`node_modules` 顶层链接），**没有改 `~/.dsh`**。

## 结论：只有 `dsh3d` 一个 profile 命中

| 文件:行 | 现值 | 应改成 |
|---|---|---|
| `~/.dsh/profiles/dsh3d/package.json:5` | `"dsh-3d-viewer": "link:<repo>"` | `"@yanzhaohui1999/dsh-3d-viewer": "link:<repo>"` |
| `~/.dsh/profiles/dsh3d/package.json:13` | `"dsh-3d-viewer"`（`dsh.profile.bundles[]`） | `"@yanzhaohui1999/dsh-3d-viewer"` |
| `~/.dsh/profiles/dsh3d/pnpm-lock.yaml:11-13` | importer key `dsh-3d-viewer` + 两条 `link:` | **不要手改**：改完 `package.json` 后在 profile 目录跑一次 `pnpm install` 重新生成 |
| `~/.dsh/profiles/dsh3d/node_modules/dsh-3d-viewer` | 指向仓库的旧符号链接 | `pnpm install` 后应变成 `node_modules/@yanzhaohui1999/dsh-3d-viewer`；旧链接不应保留 |
| `~/.dsh/profiles/dsh3d/node_modules/.pnpm/lock.yaml:11-13`、`node_modules/.package-map.json` | 生成物里的旧 key | 同上，`pnpm install` 重生成，不手改 |

其余 profile（`web` / `workpanel` / `qqbot` / `headless` / `enginetest`）的
`package.json`、lock、`cordis.patch.yml` 都没有 `dsh-3d-viewer` 引用；
`~/.dsh/profiles/node_modules` 顶层也没有它的链接。`dsh3d/cordis.patch.yml`
只覆盖 `dsh-better-sidebar` 与 `ui-settings-general`，不受包名影响。

## 修法（只改 `dsh3d`，不碰其他 profile）

```bash
# 1) 改 package.json 两处：:5 的 dependency key、:13 的 bundle 名
#    都从 dsh-3d-viewer 改成 @yanzhaohui1999/dsh-3d-viewer
# 2) 重新生成 lock 与 node_modules（在 profile 目录内）
cd ~/.dsh/profiles/dsh3d
pnpm install
# 3) 核对：旧 key 应 0 命中；新链接应存在
grep -n '"dsh-3d-viewer"' package.json pnpm-lock.yaml
ls -l node_modules/@yanzhaohui1999/dsh-3d-viewer
```

⚠️ **不要先把 `node_modules` 删掉再 install**：`pnpm install` 自己会替换旧链接；
手删只会让失败时少一份可对照的现场。若 `pnpm install` 因旧 key 与链接包名不一致而
拒绝，先保留报错原文，再检查 `package.json:5` / `:13` 是否两处都改了——只改一处时
最容易出现“依赖名改了、bundle 名没改”的半成品。

⚠️ 这是本机 profile 的迁移动作；本仓库不代改 `~/.dsh`，也不把绝对路径写进文档。
