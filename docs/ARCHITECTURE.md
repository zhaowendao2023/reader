# 架构速览

> 面向新会话/新开发者：先读这一份，再按“建议阅读顺序”下钻。
> 口径：本文件描述仓库当前代码（`dev` 分支），命令与路径均可在仓库内复现。

## 定位

「朝闻道」是一个本地媒体库应用：把收藏文件夹扫描成 SQLite 索引，再通过书架、文件浏览器、标签、搜索进入阅读/播放。

- 技术栈：Tauri 2（Rust）+ Vue 3 + Pinia + Vue Router（hash 路由）+ Vite。
- 平台：Windows 桌面、Android（同一套前端，按 `platform` 切视频后端）。
- 形态：不是“打开单本书”的阅读器，而是“收藏夹 → 索引 → 浏览 → 阅读/播放”的库应用。

## 目录地图

| 位置 | 职责 |
|---|---|
| `src/main.js` | 应用入口；Android 返回键路由栈逻辑 |
| `src/router/index.js` | 路由表；外壳页面的导航项由路由 `meta.nav` 生成，`LayOut` 只负责外壳与 `RouterView` |
| `src/components/` | 视图与交互：`LayOut`（外壳/导航）、`Home`（全量聚合）、`Display`（收藏分组）、`FileBrowser`、`SearchPage`、`TagBrowse`、`Settings`、`Recent`（最近记录）、`ComicReading`/`EpubReading`/`MobiReading`、`VideoPlayer`、`MediaViewer`、`MediaPack`；`BookCover`/`MediaCover` 是封面卡，`CoverCell` 是列表页共用的封面单元格（内含封面卡 + 名称）；页面的 scoped 样式与本页同名外置（`Home.scss`、`Display.scss`、`MediaViewer.scss`、`VideoPlayer.scss`、`Recent.scss`、`TagBrowse.css`），SFC 只保留模板与逻辑 |
| `src/js/` | 格式解析：`read.js`（打开入口）、`comic-book.js`、`epub.js`、`mobi.js`；`vendor/fflate.js` 供 MOBI 解压 |
| `src/utils/` | 数据与性能：`itemKey.js`（路径 key 与 `items.id` 的唯一入口）、`libraryView.js`（`ItemRow` → 卡片节点/排序）、`open.js`（打开条目的路由入口）、`itemMenu.js`（右键/长按菜单）、`rating.js`（星 ↔ 档位换算与过滤谓词）、`bookData.js`（书籍/封面对外入口）、`coverCache.js`（封面内存+磁盘缓存与批量读取）、`coverExtract.js`（按媒体类型提取封面）、`mediaScan.js`（扫描 + 索引 + `scanAndSyncFavorite`）、`progress.js`、`recent.js`（进度行 + items 行合并成最近记录）、`itemActions.js`。页面专属逻辑按「SFC 只留编排与视图」下沉：`homeLibrary.js`（扫描→落库→建视图）、`tagCloud.js`（标签云派生与选择）、`tagResults.js`（结果加载与三段分组）、`videoSession.js`（播放命令/轮询/续播）、`playbackHud.js`（播放 HUD 状态）、`videoGestures.js`（触屏手势/长按倍速/单击双击仲裁）、`videoKeys.js`（键盘快捷键）、`viewerImageSource.js`（看图原图缓存/预取/缩放档位）、`viewerPointer.js`（看图指针手势与双击） |
| `src/store/` | Pinia：`loadBooks`（书库/收藏夹/主题）、`settings`（偏好）、`tags`、`ratings`（评分全量 map）、`browserCache`（目录/封面/滚动缓存） |
| `src-tauri/src/` | `lib.rs`（命令注册）、`db.rs`（SQLite 与迁移）、`sync.rs`（索引/搜索）、`tags.rs`、`ratings.rs`（评分）、`mpv.rs`（Windows 播放）、`video.rs`（Android 桥接）、`import.rs`（旧 `store.bin` 迁移）、`paths.rs` |
| `src-tauri/migrations/` | 迁移 SQL：items/progress（v1）、tags（v3）、tag kind（v4）、progress total（v5）、ratings（v6） |
| `scripts/` + `ui-test.html` | 浏览器 mock 预览与 CDP 验证脚本 |

## 核心数据流

1. **扫描建索引**：收藏夹存 SQLite（`items`，`kind` = comic/video/image/pack/group/favorite）。`Home` 启动 `list_items` + `library_meta`；库为空或未同步才走 `scanAll`（扫描 → `sync_favorite` → 重新读行建视图，视图模型只有 `applyLibrary` 一份）。扫描用 Rust `read_dir_meta` 读目录自 mtime + 子项 mtime：未变子树直接从 SQLite 行重建（零 `readDir`），变了才重扫并 `sync_favorite` upsert。
2. **打开一本书**：路由 `/reading/:id?path=&name=&ext=`，`Reading.vue` 按后缀分派；`read.js` 用 zip.js RangeReader 按需读，CBZ 图片优先走 Rust `read_cbz_entry` 原生解压；同路径 zip loader 单例 + 引用计数 + 60s 空闲释放。
3. **封面**：id = sha256(规范化路径)（与 DB 主键一致），缓存 `app_data/cover-cache/v5/<id>/cover.jpg` + `index.json`；前端队列（前台 8/后台 3 并发、失败 120s 冷却），批量 IPC 读取。视频封面走 mpv 抓帧（Android 走 MediaMetadataRetriever）。
4. **进度与标签**：`progress` 按 item_id（含 `total` 总页数，供封面进度条与读完判定），500ms debounce 批量 `save_progress_map`；`tags` + `item_tags`（含 `kind` 分组）。搜索为名称 LIKE + 标签命中，系列文件折叠进目录结果。顶栏「最近」按 `ui.homeMode` 收窄范围（主界面=全部、漫画=书、影视=视频图集），页面读 `list_items` + `get_progress` 前端合并，不新增 IPC。
5. **评分**：`ratings` 一条目一行，`score` 是半星整数（1 = 半颗，10 = 五颗），0 不落库（删行）。前端 `ratings` store 一次拉全量 `list_ratings`（返回 `pathKey` 而非 id，卡片节点上直接可查）。右键菜单第三态是原位星级面板，UI 只写 1–5 整星（档位 2/4/6/8/10，换算只在 `utils/rating.js`），存量 x.5 仍按原值显示；面板选中后不关闭，显式「清除评分」写 0。书架的封面角标与过滤条都读同一份全量分值：过滤是**下限**语义、纯前端筛，`ui.scoreFilter` 为会话态不落盘；无评分时隐藏过滤条，切收藏文件夹重置为「全部」。
6. **视频双后端**：Windows 动态加载 libmpv（播放池 3、抓帧池 2、每实例专用消息泵线程）；Android 走 ExoPlayer 的 Kotlin 插件（`video_*`）。两套命令语义对齐，前端只切前缀。命令层各自收敛样板：`video.rs` 全部命令走 `android_call!`/`mobile_call`，`mpv.rs` 走 `with_player`（`mpv_get_state` 例外：500ms 轮询只读状态缓存，不进 `spawn_blocking`）。

## 持久化

| 存储 | 内容 |
|---|---|
| `reader.db`（SQLite，WAL） | items / progress / tags / item_tags / ratings / schema_migrations |
| `store.bin` | 主题与阅读排版（`theme` / `cssVars`） |
| `settings.bin` | 应用偏好（视图、侧栏、倍速、跳转步长、最近页形态等） |
| `cover-cache/` | 封面缩略图 + manifest |

迁移在启动时按 `schema_migrations` 版本号重放；v2 是一次性导入旧 `store.bin`/`progress.json` 的逻辑，旧文件不存在时只打日志并继续（属于正常现象）。

## 平台差异

- **Windows**：视频走 `src-tauri/src/mpv.rs`，运行时按**可执行文件同目录**定位 `libmpv-2.dll`（不读环境变量，避免依赖用户侧配置）；debug 构建额外回退到 `src-tauri/`。发布包里由 `bundle.resources` 从 `src-tauri/libmpv-2.dll` 投放，该 DLL 不入库。

  **获取 DLL（新机器首次打包前置）**：`pnpm install` 的 `postinstall` 会自动执行 `scripts/fetch-mpv.mjs` 下载 [zhongfly/mpv-winbuild](https://github.com/zhongfly/mpv-winbuild/releases/tag/2026-11-26-1eab28e7b5) 的 `mpv-dev-lgpl-x86_64-20261126-git-1eab28e7b5.7z`（约 29 MB，解压后 DLL 约 98 MB）并解压出 `src-tauri/libmpv-2.dll`，带进度显示。脚本内写死了构建 tag、压缩包 `sha256=11a3542196c377fc2e8a1e9aa86acfd3b82ed2b738d057c238bd93e39d4847e9` 和 DLL 哈希，按 `ghfast.top` → `gh-proxy.com` → GitHub 直连的顺序回退；DLL 已存在且哈希匹配时跳过，网络失败只警告、不阻断安装。需要补下或强制重下时执行 `pnpm mpv:fetch`（追加 `-- --force` 强制）。缺失时 `tauri build` 会失败。分发合规（LGPL 声明与可替换说明）见 `src-tauri/NOTICE.md`，随包投放。

- **Android**：视频走 `video.rs` → Kotlin `VideoPlugin`（ExoPlayer）；系统栏/返回键/全文件访问也是 Kotlin 插件。
  - `MainActivity` 把实体返回键与 Android 13+ 预测性返回统一交给 `onBackPressedDispatcher`，再 `evaluateJavascript` 调前端 `window.__handleAndroidBack()`；只有前端判定已在主界面并返回 `"exit"` 时才 `finish()`（模板自带的 `WryActivity` 只看 `WebView.canGoBack()`，会直接退出应用）。
  - `VideoPlugin` 的 `TextureView` 必须垫在 WebView 之下：前端把舞台做成全屏透明的「洞」，控制栏/HUD 都画在 WebView 上，放上面会把它们一起盖掉。`TextureView` 默认把画面铺满 view，所以等比适配要把「铺满」的逆比例（`sx`/`sy`）乘进 transform，否则画面会被放大裁切。黑边不能用 `TextureView.setBackgroundColor`（它不支持背景 drawable，会直接抛错），黑底放在外层 `FrameLayout` 容器上。
- **Android 工程本体不入库，手写部分入库**：`src-tauri/gen/` 被 `.gitignore` 忽略，`tauri android init` 生成的只是原版 Tauri 骨架。我们自己的那层真源在 `src-tauri/android/kotlin/`（`SystemUiPlugin` / `AllFilesPlugin` / `VideoPlugin`）加脚本 `scripts/android-restore.mjs`，它把插件源码、清单权限（`MANAGE_EXTERNAL_STORAGE` 等）和 `media3-exoplayer`/`core-ktx` 依赖落回生成目录。新机器或重新 init 之后：`pnpm tauri android init` → `pnpm android:restore` → `pnpm tauri android build`（需要 JDK 17，AGP 8.11 的硬要求）。脚本幂等，重复执行只报实际改动。

## 已知工程风险

1. `src-tauri/tauri.conf.json` 不再保留调试端口；CDP 调试必须走 `scripts/dev-launch.ps1`（临时注入、退出还原）。
2. `assetProtocol.scope.allow` 仍含 `"**"`，`capabilities/default.json` 是 `fs:read-all`/`write-all` + scope `"**"`（本地媒体库需要宽文件访问，但尚未按收藏根目录收窄）；CSP 里的第三方模板域名已清除，`img-src https://*` 与 `script-src 'unsafe-eval'` 仍在。
3. 无 CI；回归靠本地检查：`pnpm lint` / `pnpm test:js`（纯逻辑单测）、`pnpm check:rust`、`pnpm e2e`（浏览器端到端）与人工走查。Rust 侧另有 `cargo test`。
4. 封面缓存无容量上限；EPUB/MOBI 未做虚拟化；跨会话无 zip/spine 缓存。

## 建议阅读顺序

1. `src-tauri/src/lib.rs` 的 `generate_handler!` 命令清单 + `src-tauri/migrations/001_init.sql`。
2. `src/utils/mediaScan.js` 的 mtime 快路径 + `src-tauri/src/sync.rs` 的 `sync_favorite_inner`。
3. `src/js/read.js` + `src/js/comic-book.js`。
4. `src/utils/bookData.js` → `coverCache.js` / `coverExtract.js` 的封面流水线。
5. `src/components/VideoPlayer.vue` + `src/utils/videoSession.js` + `videoGestures.js` / `videoKeys.js` / `playbackHud.js` + `mpv.rs` / `video.rs`。
6. `src/components/Reading.vue`。
