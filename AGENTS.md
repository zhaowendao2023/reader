# 项目工作约定

> 作用域：本仓库的全部改动。本文件是 agent 的入口——先读这里，再按链接下钻；项目事实以代码、配置和命令输出为准。
> 代码规范：`docs/CONVENTIONS.md`（通用约定，不绑定目录与文件）；项目地图与入口：`docs/ARCHITECTURE.md`；测试与坑：`docs/TESTING.md`。
> 跨项目个人默认值（语言、工具、注释、依赖与 Git、回答收敛）在 `~/.dsh/AGENTS.md`；本文件只放本仓库专属约定。

## 项目速览

- 定位：本地媒体库（收藏夹 → SQLite 索引 → 浏览 → 阅读/播放）。Tauri 2 + Vue 3 + Pinia + Vue Router（hash）+ Vite，Windows/Android 共用前端。
- 包管理器：pnpm（`pnpm-lock.yaml` 是唯一锁文件），不要用 npm/yarn。

| 场景 | 命令 |
|---|---|
| 装依赖（含 libmpv 下载） | `pnpm install` |
| 浏览器 mock 预览 | `pnpm dev` → `http://localhost:1420/ui-test.html` |
| 前端编译验证 | `pnpm exec vite build` |
| 前端 lint / Rust lint | `pnpm lint`（ESLint）、`pnpm check:rust`（clippy）、`pnpm fmt:rust`（rustfmt 校验） |
| 前端单测 / 端到端 | `pnpm test:js`（Vitest）、`pnpm e2e`（Playwright，约 40 秒） |
| Rust 检查/测试 | `cd src-tauri; cargo check`、`cargo test` |
| 真实窗口 + CDP | `powershell -ExecutionPolicy Bypass -File scripts/dev-launch.ps1` |

三条硬约束（其余见代码规范）：

- 新增能力先查 `docs/ARCHITECTURE.md` 的入口，不复制既有逻辑（路径 key、打开条目、封面、索引各只有一套）。
- 设计系统只在既有主题令牌与统一图标组件里扩展，不引第二套 UI/图标库。
- 生成文件不手改；调试参数只由调试脚本临时注入，不写回发布配置。

## 指令边界

- 在用户给出“执行 / 改 / 删 / 提交”这类明确指令之前，一律按审查或分析阶段处理，不产生任何改动。
- 其余必须确认项（不可逆修改、认证与密钥、生产数据、部署发布、新增生产依赖等）见 `~/.dsh/AGENTS.md`。

验证先用最小单元迭代（单场景 / 单用例），通过后再跑到全量；全量用于收尾确认，不作为迭代手段。跨模块改动（公共逻辑、状态、路由、mock）才升到全量档。