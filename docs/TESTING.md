# 测试指南

> 五层：静态检查 → 纯逻辑单测 → 浏览器端到端 → 前端编译 → 真实窗口。先跑最轻的，能覆盖问题即可。

## 1. 静态检查（秒级）

```powershell
pnpm lint          # ESLint（eslint.config.js，flat config）
pnpm lint:fix      # 同上，自动修可修项
pnpm check:rust    # cargo clippy --all-targets
pnpm fmt:rust      # cargo fmt --check
```

`pnpm lint` 扫 `.vue` / `.js` / `.mjs`，含 `tests/unit` 与 `tests/e2e`。`src/js/epub.js`、`src/js/mobi.js`、`src/js/epubcfi.js` 是 foliate-js 上游代码，`src/js/vendor/` 是第三方解压库，都列入忽略。`no-undef` 关闭，因为自动导入的名字在源码里并不存在。

## 2. 纯逻辑单测（<1 秒）

```powershell
pnpm test:js       # vitest run，用例在 tests/unit/
```

只测不依赖浏览器与 Tauri 的纯函数：`media` 的格式判定与图片尺寸头解析、`tagColor`、`tagKind`、`libraryView`、`recent`（最近记录合并/文案）、`itemKey`。新增这类工具时同步补用例；需要 DOM 或 IPC 的逻辑留给端到端。

## 3. 浏览器端到端（Playwright，约 50 秒）

```powershell
pnpm e2e                            # 全部用例
pnpm exec playwright test tests/e2e/tags.spec.js   # 只跑一个文件
pnpm e2e:ui                         # 带界面的录制/调试模式
```

跑的是 `http://localhost:1420/ui-test.html`：先注入 `scripts/ui-mock.js`（Tauri IPC 的浏览器替身），再加载前端。`playwright.config.js` 会自己拉起/复用 Vite，并用本机已安装的 Chrome（`channel: "chrome"`），不额外下载浏览器。

用例在 `tests/e2e/`：`app.js` 提供 `boot()`（打开页面等外壳）与 `visit()`（先在主界面跑一次扫描、等库索引落库，再切到目标路由——mock 的库是空的，扫描前直接深链接会拿到空结果）。`fixtures.js` 在每个用例收尾统一断言：页面无运行时错误、`window.__UI_MOCK__.unhandled` 为空。mock 少一条命令通常只让局部空白，这里会直接标红；需要严格模式时用 `ui-test.html?strict=1`（未实现的命令改为抛错）。

失败现场留在 `test-results/`：截图、ARIA 快照、trace（`pnpm exec playwright show-trace <zip>`），已被 `.gitignore` 忽略。

## 4. 前端编译验证

```powershell
pnpm exec vite build
```

只验证打包是否通过（模板/语法/引用错误）。

## 5. 真实窗口（交互/状态类 bug 主路径）

```powershell
powershell -ExecutionPolicy Bypass -File scripts/dev-launch.ps1
```

脚本行为：

1. 预检并清理残留 dev 进程链（tauri.js / vite / cargo / reader.exe）。
2. 若 `tauri.conf.json` 没有 `additionalBrowserArgs`，临时注入 `--remote-debugging-port=9222 --remote-allow-origins=*` 并备份原文件。
3. 启动 `pnpm tauri dev`，日志写入 `tauri-dev.log`（旧日志改名 `.old`）。
4. 退出后按字节还原配置；被强杀时下次运行开头自愈还原。

端到端只能覆盖浏览器里的假 app；文件系统权限、libmpv 播放、系统栏这类只在 WebView2 里成立的行为，仍要开真实窗口手点。需要脚本化时用 9222 端口接 CDP。

## 坑清单

- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 环境变量在本项目无效（wry 显式覆盖），只有 `tauri.conf.json` 的 `additionalBrowserArgs` 生效——所以必须走 `scripts/dev-launch.ps1`，不要手工把调试端口写回配置。
- `vite.config.js` 的 `server.strictPort = true`：1420 被旧 `pnpm dev` 占住时，`tauri dev` 起不来。用 `Get-NetTCPConnection -LocalPort 1420 -State Listen` 查，`taskkill /PID <pid> /T /F` 清。Playwright 的 `webServer` 会自动起/复用 dev server，跑完只关自己拉起的那一个。
- `vite.config.js` 已把 `src-tauri`、`test-results/`、`playwright-report/` 排除出监听——否则测试产物写入会触发整页 reload，把跑到一半的用例重置回首页。
- `tauri-dev.log` 被残留进程占用时，先改名再启动。
- Windows 视频链路需要 `libmpv-2.dll`（运行时找 exe 同目录；本地开发放在 `src-tauri/libmpv-2.dll`，debug 构建会回退到该路径）。该文件由 `pnpm install` 的 `postinstall` 自动下载，可用 `pnpm mpv:fetch` 补下或加 `-- --force` 重下；没有 DLL 时视频命令报错，`cargo test` 中相关用例会跳过。
- `pnpm.ps1` 若被执行策略拦截，改用 `pnpm.cmd` 或 `corepack enable`。
- 改动 Rust 后跑 `pnpm fmt:rust`；不合格式就 `cd src-tauri; cargo fmt`，不要手调换行。
- 端到端用例共用同一份 mock 存储，配置里固定 `workers: 1`；想让用例并行需要先给每个 worker 独立状态。
- 标签页等带吸顶分组的页面，Playwright 的坐标点击会被吸顶标题挡住，用 `locator.evaluate((el) => el.click())` 派发。

## 测试书与夹具

| 文件 | 用途 |
|---|---|
| `scripts/testbook.cbz` / `testbook2.cbz` / `testbook3.cbz` | 漫画（CBZ）阅读与列表 |
| `scripts/testbook.epub` | EPUB 阅读与目录 |
| `scripts/art-pack.png` / `art-cover.png` | 图包/封面 mock 数据 |

`scripts/_*.mjs` 为本地临时脚本，已被 `.gitignore` 忽略，不属于仓库测试资产。
