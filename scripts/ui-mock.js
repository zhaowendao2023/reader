// ui-mock.js — Tauri API 模拟，用于在浏览器中验证 UI（仅开发/测试用）
(() => {
  if (window.__TAURI_INTERNALS__) return;

  // 严格模式（ui-test.html?strict=1）：未实现的命令直接抛错而不是只 warn。
  // 两种模式都把未实现的命令记进 __UI_MOCK__.unhandled，供场景验证断言为空。
  const strict = /[?&]strict=1/.test(location.search) || window.__MOCK_STRICT__ === true;
  const unhandled = [];

  const norm = (p) => String(p).replace(/\//g, "\\").toLowerCase();
  const normEnd = (p) => {
    let s = norm(p);
    while (s.endsWith("\\")) s = s.slice(0, -1);
    return s;
  };

  // 虚拟文件系统：key 为规范化目录路径（小写反斜杠）
  const bytesRef = {
    testbook: "/scripts/testbook.cbz",
    testbook2: "/scripts/testbook2.cbz",
    testbook3: "/scripts/testbook3.cbz",
    epub: "/scripts/testbook.epub",
    artpack: "/scripts/art-pack.png",
    artcover: "/scripts/art-cover.png",
  };
  const FS = {
    "f:": [
      { name: "Comics", isDir: true },
      { name: "Documents", isDir: true },
      { name: "Manga", isDir: true },
    ],
    "f:\\comics": [
      { name: "Test Series 1", isDir: true },
      { name: "Test Series 2.cbz", isDir: false, ref: "testbook3" },
      { name: "Novel.epub", isDir: false, ref: "epub" },
      { name: "Making Of.mp4", isDir: false, ref: null },
      { name: "Making Of 2.mp4", isDir: false, ref: null },
      { name: "Art Pack.jpg", isDir: false, ref: "artpack" },
      { name: "Cover Art.png", isDir: false, ref: "artcover" },
    ],
    "f:\\comics\\test series 1": [
      { name: "Test Series 1 - Vol 01.cbz", isDir: false, ref: "testbook" },
      { name: "Test Series 1 - Vol 02.cbz", isDir: false, ref: "testbook2" },
    ],
    "f:\\documents": [],
    "f:\\manga": [{ name: "Other Book.cbz", isDir: false, ref: "testbook2" }],
    // 图片阅览（/media）的翻页验收数据：竖图 + 方图，覆盖跟手、回弹与尺寸变化。
    "f:\\comics\\art pack": [
      { name: "01 Art Pack.png", isDir: false, ref: "artpack" },
      { name: "02 Cover Art.png", isDir: false, ref: "artcover" },
      { name: "03 Art Pack.png", isDir: false, ref: "artpack" },
    ],
  };

  if (window.__PREFETCH_TEST_FILES__) {
    const extra = [];
    const count = Number(window.__PREFETCH_TEST_FILES__) || 0;
    for (let i = 1; i <= count; i++) {
      extra.push({ name: `Prefetch Vol ${String(i).padStart(3, "0")}.cbz`, isDir: false, ref: "testbook" });
    }
    FS["f:\\comics"] = [...FS["f:\\comics"], ...extra];
  }

  // 懒加载字节
  const bytesCache = new Map();
  const getBytes = async (ref) => {
    if (!ref) return new Uint8Array(0);
    if (!bytesCache.has(ref)) {
      const url = bytesRef[ref];
      const res = await fetch(url);
      if (!res.ok) throw new Error("mock: fetch failed " + url);
      bytesCache.set(ref, new Uint8Array(await res.arrayBuffer()));
    }
    return bytesCache.get(ref);
  };

  const findDir = (path) => {
    const k = normEnd(path);
    return FS[k] || null;
  };

  // 资源句柄
  const resources = new Map();
  let ridSeq = 1000;
  const storeRids = new Map(); // rid -> store path
  let storeSeq = 9000;

  // 内存 store 数据（预置测试数据）
  const mockData = {
    books: {},
    cssVars: { fontSize: 16, marginBottom: 1.5, letterSpacing: 2, lineHeight: 1.6 },
    theme: true,
    favoriteDirs: [
      { path: "F:\\Comics", name: "Comics" },
      { path: "F:\\Manga", name: "Manga" },
    ],
    mobileRoot: null,
  };

  // 阅读进度：get_progress / save_progress_map 的内存替身
  const progressRows = new Map();

  // 评分：list_ratings / set_rating 的内存替身，pathKey -> 1..10
  const ratingRows = new Map();

  const callbacks = new Map();
  let cbSeq = 1;

  // ===== 库索引假数据：sync_favorite 写入，list_items 读出 =====
  // 与 Rust sync.rs 的 items 行保持同名字段（camelCase），Home 的
  // 「扫描 → 落库 → 读行建视图」链路才能在浏览器里走通。
  const itemsTable = new Map();
  const rowOf = (entry) => ({
    id: entry.pathKey,
    kind: entry.kind,
    mediaType: entry.mediaType ?? null,
    name: entry.name,
    ext: entry.ext ?? null,
    pathKey: entry.pathKey,
    parentPath: entry.parentPath ?? null,
    folder: entry.folder ?? null,
    size: entry.size ?? null,
    mtime: entry.mtime ?? null,
    extra: entry.extra ?? null,
    createdAt: 1,
    updatedAt: 2,
    matchedTags: [],
  });

  // ===== 标签夹具（tags.rs 的内存替身）=====
  // 标签在 Rust 侧是 items 表上的多对多关系，mock 没有写入口，因此按条目在库里的
  // 序号派生一份稳定映射：同一份库每次得到同一组标签与计数，只用于标签页的
  // 布局/交互走查（不是真实标签语义，别拿它判断搜索/推荐）。
  const TAG_SEED = [
    { name: "日漫", kind: "genre" },
    { name: "全彩", kind: "genre" },
    { name: "单行本", kind: "genre" },
    { name: "日常", kind: "genre" },
    { name: "悬疑", kind: "genre" },
    { name: "短篇", kind: "genre" },
    { name: "测试系列", kind: "series" },
    { name: "测试作者", kind: "author" },
    { name: "封面集", kind: "" },
    { name: "合集", kind: "" },
  ];
  // 可变：rename/delete/set_kind 会改动它；count 每次现算，不缓存。
  const tagRows = TAG_SEED.map((t) => ({ ...t, deleted: false }));

  const taggedRows = () =>
    Array.from(itemsTable.values())
      .filter((r) => ["comic", "pack", "group", "video", "image"].includes(r.kind))
      .sort((a, b) => String(a.pathKey).localeCompare(String(b.pathKey)));

  // 每个条目固定挂 2-3 个标签，且第一条恒定挂「日漫」，保证它计数最高、
  // 标签页的「精选」浏览态一定有内容。
  const buildTagState = () => {
    const rows = taggedRows();
    const tags = tagRows
      .map((t, i) => ({ id: i + 1, name: t.name, kind: t.kind, count: 0, deleted: t.deleted }))
      .filter((t) => !t.deleted);
    const links = new Map();
    rows.forEach((r, idx) => {
      const ids = new Set([tags[0]?.id]);
      ids.add(tags[idx % tags.length].id);
      ids.add(tags[(idx * 3 + 2) % tags.length].id);
      links.set(r.pathKey, ids);
      for (const id of ids) {
        const t = tags.find((x) => x.id === id);
        if (t) t.count++;
      }
    });
    return { rows, tags: tags.map(({ deleted, ...t }) => t), links };
  };

  // ===== mpv 假状态：浏览器里也能完整渲染播放器 UI =====
  const mpvState = {
    playing: true,
    paused: false,
    position: 0,
    duration: 342.0,
    speed: 1,
    path: "",
    codec: "h264",
  };
  let mpvLastTick = Date.now();

  const invoke = async (cmd, args = {}, options = {}) => {
    switch (cmd) {
      // ===== 业务命令 =====
      case "list_drives":
        return ["F:\\"];

      // ===== 库索引（对应 sync.rs / tags.rs 的命令） =====
      case "get_favorites":
        return mockData.favoriteDirs.map((d) => ({ pathKey: normEnd(d.path), name: d.name }));
      case "add_favorite":
        mockData.favoriteDirs.push({ path: args.path, name: args.name });
        return null;
      case "remove_favorite":
        mockData.favoriteDirs = mockData.favoriteDirs.filter((d) => normEnd(d.path) !== normEnd(args.path));
        return null;
      case "clear_library":
        itemsTable.clear();
        return null;
      case "sync_favorite": {
        const { favorite, entries = [] } = args;
        if (favorite) itemsTable.set(favorite.pathKey, rowOf(favorite));
        for (const e of entries) itemsTable.set(e.pathKey, rowOf(e));
        return { favorites: 1, entries: entries.length, missing: 0 };
      }
      case "list_items":
        return Array.from(itemsTable.values()).map((r) => JSON.parse(JSON.stringify(r)));
      case "library_meta":
        return { synced: itemsTable.size > 0 };
      case "search_items": {
        const q = String(args.query || "").trim().toLowerCase();
        const limit = Number(args.limit) || 60;
        const rows = Array.from(itemsTable.values());
        const items = rows
          .filter((r) => q && String(r.name || "").toLowerCase().includes(q))
          .slice(0, limit)
          .map((r) => ({ ...r, matchedTags: [] }));
        // 单文件命中按父目录聚合，SearchPage 需要父目录行才能显示「在 xx 中」
        const parentKeys = new Set(items.map((r) => r.parentPath).filter(Boolean));
        const parents = rows.filter((r) => parentKeys.has(r.pathKey)).map((r) => ({ ...r }));
        return { items, parents };
      }
      case "get_progress":
        return Array.from(progressRows.values()).map((r) => ({ ...r }));
      case "save_progress_map": {
        const entries = args.entries || [];
        for (const e of entries) {
          progressRows.set(e.itemId, {
            itemId: e.itemId,
            kind: e.kind,
            page: e.page ?? null,
            position: e.position ?? null,
            total: e.total ?? null,
            updatedAt: e.ts ?? Date.now(),
          });
        }
        return entries.length;
      }
      case "get_item_tags":
        return [];
      case "set_item_tags":
        return [];
      case "read_dir_meta": {
        const dir = findDir(args.path);
        if (!dir) throw new Error("mock: dir not found " + args.path);
        return {
          selfMtime: null,
          entries: dir.map((e) => ({ name: e.name, isDir: !!e.isDir, mtime: null })),
        };
      }
      case "read_cover_cache_batch": {
        // mock 没有磁盘封面缓存：全部按 MISSING 返回，上层回退到现提取
        const n = (args.entries || []).length;
        const buf = new ArrayBuffer(n * 4);
        new Uint32Array(buf).fill(0xffffffff);
        return buf;
      }
      // 原生解压在 mock 里没有实现；read.js 捕获后回退 zip.js，不算「未处理命令」
      case "read_cbz_entry":
        throw new Error("mock: read_cbz_entry 未实现（回退 zip.js）");
      case "get_primary_storage_path":
        return "F:\\";
      case "check_all_files_access":
        return true;
      case "open_all_files_access_settings":
        return null;
      case "get_system_bar_insets":
        return { top: 0, bottom: 0 };
      case "set_system_bars":
        return null;
      case "force_rescan":
        return null;

      // ===== 标签（tags.rs 的内存替身，见上方 TAG_SEED）=====
      case "list_tags":
        return JSON.parse(JSON.stringify(buildTagState().tags));
      case "get_tag_items": {
        const want = (args.tagIds || []).map(Number);
        const state = buildTagState();
        const matched = state.rows.filter((r) =>
          want.every((id) => state.links.get(r.pathKey)?.has(id))
        );
        const items = matched.slice(0, Number(args.limit) || 100).map((r) =>
          JSON.parse(
            JSON.stringify({
              ...r,
              matchedTags: want.map((id) => state.tags.find((t) => t.id === id)?.name).filter(Boolean),
            })
          )
        );
        // 单文件命中要给父目录行，结果区才能按「在 xx 中」分组
        const parentKeys = new Set(items.map((r) => r.parentPath).filter(Boolean));
        const parents = Array.from(itemsTable.values())
          .filter((r) => parentKeys.has(r.pathKey))
          .map((r) => JSON.parse(JSON.stringify(r)));
        return { items, parents };
      }
      case "get_tag_samples": {
        const state = buildTagState();
        return (args.tagIds || []).map((tagId) => ({
          tagId: Number(tagId),
          names: state.rows
            .filter((r) => r.kind === "comic" && state.links.get(r.pathKey)?.has(Number(tagId)))
            .map((r) => r.name)
            .slice(0, 60),
        }));
      }
      case "rename_tag": {
        const tag = tagRows[Number(args.tagId) - 1];
        if (tag) tag.name = String(args.name || "").trim();
        return null;
      }
      case "delete_tag": {
        const tag = tagRows[Number(args.tagId) - 1];
        if (tag) tag.deleted = true;
        return null;
      }
      case "set_tag_kind": {
        const tag = tagRows[Number(args.tagId) - 1];
        // 与 Rust normalize_kind 一致：只认四种，其余归空
        const kind = (args.kind || "").trim();
        if (tag) tag.kind = ["author", "series", "character", "genre"].includes(kind) ? kind : "";
        return null;
      }

      // ===== 评分（ratings.rs 的内存替身）=====
      // 与 Rust 一致：1..10 档位整数，0 = 清除；条目不在库中报错。
      case "list_ratings":
        return Array.from(ratingRows.entries())
          .filter(([pathKey]) => itemsTable.get(pathKey)?.missing !== 1)
          .map(([pathKey, score]) => ({ pathKey, score }));
      case "set_rating": {
        const key = args.pathKey;
        const score = Number(args.score) || 0;
        if (!itemsTable.has(key)) throw new Error("mock: 条目不在库中，无法评分");
        if (score < 0 || score > 10) throw new Error("mock: 评分必须是 0 到 10 的半星整数");
        if (score === 0) ratingRows.delete(key);
        else ratingRows.set(key, score);
        return null;
      }

      // ===== fs =====
      case "plugin:fs|read_dir": {
        const dir = findDir(args.path);
        if (!dir) throw new Error("mock: dir not found " + args.path);
        return dir.map((e) => ({
          name: e.name,
          isFile: !e.isDir,
          isDirectory: !!e.isDir,
          isSymlink: false,
        }));
      }
      case "plugin:fs|exists": {
        const p = args.path;
        const k = normEnd(p);
        if (FS[k] !== undefined) return true;
        // 文件是否存在（在父目录列表中查找）
        const parts = k.split("\\");
        parts.pop();
        const parent = parts.join("\\");
        const list = FS[parent];
        if (list) {
          const name = k.split("\\").pop();
          const hit = list.find((e) => !e.isDir && norm(e.name) === name);
          if (hit) return true;
        }
        return false;
      }
      case "plugin:fs|mkdir":
        return null;
      case "plugin:fs|remove":
        return null;
      case "plugin:fs|open": {
        const p = args.path;
        const k = normEnd(p);
        const parts = k.split("\\");
        const name = parts.pop();
        const parent = parts.join("\\");
        const list = FS[parent];
        const entry = list && list.find((e) => !e.isDir && norm(e.name) === name);
        if (!entry) throw new Error("mock: open failed " + p);
        const rid = ++ridSeq;
        resources.set(rid, { path: k, ref: entry.ref, offset: 0 });
        return rid;
      }
      case "plugin:fs|fstat": {
        const h = resources.get(args.rid);
        if (!h) throw new Error("mock: bad rid " + args.rid);
        const bytes = await getBytes(h.ref);
        return {
          isFile: true, isDirectory: false, isSymlink: false,
          size: bytes.byteLength, mtime: null, atime: null, birthtime: null,
          readonly: false, fileAttributes: 0, dev: 0, ino: 0, mode: 0, nlink: 1, uid: 0, gid: 0, rdev: 0, blksize: 0, blocks: 0,
        };
      }
      case "plugin:fs|read": {
        const h = resources.get(args.rid);
        if (!h) throw new Error("mock: bad rid " + args.rid);
        const bytes = await getBytes(h.ref);
        const start = h.offset;
        const len = Math.min(args.len, bytes.byteLength - start);
        const out = new Uint8Array(args.len);
        out.fill(0);
        if (len > 0) out.set(bytes.subarray(start, start + len), 0);
        h.offset = start + len;
        // 末尾追加 8 字节大端 nread
        const withCount = new Uint8Array(args.len + 8);
        withCount.set(out, 0);
        const dv = new DataView(withCount.buffer);
        dv.setBigUint64(args.len, BigInt(len), false);
        return withCount.buffer;
      }
      case "plugin:fs|seek": {
        const h = resources.get(args.rid);
        if (!h) throw new Error("mock: bad rid " + args.rid);
        const bytes = await getBytes(h.ref);
        const size = bytes.byteLength;
        let off = args.offset;
        if (args.whence === 1) off = h.offset + args.offset;      // Current
        else if (args.whence === 2) off = size + args.offset;     // End
        h.offset = Math.max(0, Math.min(off, size));
        return h.offset;
      }
      case "plugin:fs|read_file": {
        const p = args.path;
        const k = normEnd(p);
        const parts = k.split("\\");
        const name = parts.pop();
        const parent = parts.join("\\");
        const list = FS[parent];
        const entry = list && list.find((e) => !e.isDir && norm(e.name) === name);
        if (!entry) throw new Error("mock: read_file not found " + p);
        const bytes = await getBytes(entry.ref);
        // 必须返回副本：封面 worker 用 transferable 零拷贝收发字节，真机每次 invoke
        // 都是新 buffer，而 mock 的 bytesCache 是跨调用共享的——直接把缓存 buffer
        // 交出去会被 transfer 掉，后续读到 detached ArrayBuffer（看图页会报
        // "Cannot perform Construct on a detached ArrayBuffer"）。
        return bytes.buffer.slice(0);
      }
      case "plugin:fs|write_file":
        return null;
      case "plugin:fs|read_text_file": {
        // 封面清单在 AppData，mock 没有这套目录：按「文件不存在」返回空串，
        // 上层 JSON.parse 失败后走空清单分支
        const k = normEnd(args.path);
        const parts = k.split("\\");
        const name = parts.pop();
        const list = FS[parts.join("\\")];
        const entry = list && list.find((e) => !e.isDir && norm(e.name) === name);
        if (!entry) return "";
        return new TextDecoder().decode(await getBytes(entry.ref));
      }
      case "plugin:fs|stat": {
        const k = normEnd(args.path);
        const parts = k.split("\\");
        const name = parts.pop();
        const list = FS[parts.join("\\")];
        const entry = list && list.find((e) => !e.isDir && norm(e.name) === name);
        if (!entry) throw new Error("mock: stat not found " + args.path);
        const bytes = await getBytes(entry.ref);
        return {
          isFile: true,
          isDirectory: false,
          isSymlink: false,
          size: bytes.byteLength,
          mtime: null,
          atime: null,
          birthtime: null,
          readonly: false,
        };
      }

      // ===== path =====
      case "plugin:path|extname": {
        const p = args.path;
        const m = /\.([^.\\/]+)$/.exec(p);
        return m ? m[1] : "";
      }
      case "plugin:path|basename": {
        const p = String(args.path).replace(/\\/g, "/").split("/").pop();
        if (args.ext) return p.slice(0, -("." + args.ext).length);
        return p;
      }
      case "plugin:path|dirname": {
        const p = String(args.path).replace(/\\/g, "/");
        const i = p.lastIndexOf("/");
        return i < 0 ? "." : p.slice(0, i).replace(/\//g, "\\");
      }
      // baseDir 解析：mock 没有 AppData 目录树，原样返回传入路径
      case "plugin:path|resolve_directory":
        return String(args.path || "");

      // ===== store =====
      case "plugin:store|load": {
        const rid = ++storeSeq;
        storeRids.set(rid, args.path);
        return rid;
      }
      case "plugin:store|get_store":
        return null;
      case "plugin:store|get": {
        const key = args.key;
        const v = mockData[key];
        return v === undefined ? [null, false] : [JSON.parse(JSON.stringify(v)), true];
      }
      case "plugin:store|set": {
        mockData[args.key] = args.value;
        return null;
      }
      case "plugin:store|save":
        return null;
      case "plugin:store|delete": {
        delete mockData[args.key];
        return null;
      }
      case "plugin:store|has":
        return mockData[args.key] !== undefined;
      case "plugin:store|keys":
        return Object.keys(mockData);

      // ===== dialog =====
      case "plugin:dialog|open":
        return null;

      // ===== window / event =====
      case "plugin:window|create":
      case "plugin:window|start_dragging":
      case "plugin:window|close":
      case "plugin:event|emit":
      case "plugin:event|listen":
      case "plugin:event|unlisten":
      case "plugin:resources|close":
        return null;

      // ===== mpv =====
      case "mpv_play":
        mpvState.playing = true;
        mpvState.paused = false;
        mpvState.position = 0;
        mpvState.duration = 342.0;
        mpvState.path = args.path || "";
        mpvLastTick = Date.now();
        return null;
      case "mpv_pause":
        mpvState.paused = !!args.paused;
        return null;
      case "mpv_seek":
        mpvState.position = Math.max(0, Number(args.seconds) || 0);
        return null;
      case "mpv_get_state": {
        const now = Date.now();
        // 模拟播放推进（30x，便于截图看到进度条填充）
        if (mpvState.playing && !mpvState.paused) {
          mpvState.position = Math.min(
            mpvState.duration,
            mpvState.position + ((now - mpvLastTick) / 1000) * 30
          );
        }
        mpvLastTick = now;
        return JSON.parse(JSON.stringify(mpvState));
      }
      case "mpv_set_bounds":
      case "mpv_stop":
      case "mpv_stop_all":
      case "mpv_release":
        return null;
      // 无真实解码器：显式失败，封面链路会回退到占位/跳过
      case "mpv_grab_frame":
        throw new Error("mock: mpv_grab_frame 未实现");
      case "plugin:window|set_background_color":
      case "plugin:window|show":
      case "plugin:window|set_focus":
      case "plugin:fs|rename":
        return null;
      case "plugin:window|is_fullscreen":
        return false;
      case "mpv_get_volume":
        return Number(mockData.volume ?? 100);
      case "mpv_set_volume":
        mockData.volume = Math.max(0, Math.min(100, Number(args.volume) || 0));
        return mockData.volume;
      case "mpv_set_speed":
        mpvState.speed = Math.max(0.5, Math.min(2, Number(args.speed) || 1));
        return mpvState.speed;

      default: {
        unhandled.push(cmd);
        console.warn("[mock] unhandled invoke", cmd, args);
        if (strict) throw new Error("[mock] unhandled invoke: " + cmd);
        return null;
      }
    }
  };

  window.__TAURI_INTERNALS__ = {
    invoke,
    transformCallback(cb, once = false) {
      const id = cbSeq++;
      callbacks.set(id, { cb, once });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    metadata: { currentWindow: { label: "main", width: 1080, height: 720 } },
    convertFileSrc: (p) => p,
  };
  window.__UI_MOCK__ = { ready: true, strict, unhandled, ratingRows };
  console.log("[mock] Tauri internals mocked");
})();
