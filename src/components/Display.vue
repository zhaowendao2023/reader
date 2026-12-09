<script setup>
import { useBooks } from "../store/loadBooks";
import { useSettings } from "../store/settings";
import { useUI } from "../store/ui";
import { invoke } from "@tauri-apps/api/core";
import { covers, canonKey, enqueueCover, prefetchCovers } from "../store/browserCache";
import { isVideo } from "../utils/media";
import { openComic, openImage, openMediaPack, openVideo } from "../utils/open";
import { readingProgressOf } from "../utils/progress";
import { scanAndSyncFavorite } from "../utils/mediaScan";
import { entranceActive, markEntrancePlayed } from "../utils/entranceOnce";
import { createScrollRestorer } from "../utils/scrollAnchor";
import { closeContextMenu, openContextMenu, openGenericMenu } from "../utils/contextMenu";
import { buildItemMenu } from "../utils/itemMenu";
import { useItemActions } from "../utils/itemActions";
import { useRatings } from "../store/ratings";
import { matchesMin, starsToScore } from "../utils/rating";
import ScoreFilter from "./ScoreFilter.vue";
import { useCellLongPress } from "../utils/longPress";
import { useLazyCovers } from "../utils/lazyCovers";
import Icon from "./Icon.vue";
import CoverCell from "./CoverCell.vue";

const booksStore = useBooks();
const settings = useSettings();
const ui = useUI();
const router = useRouter();
const favoriteDirs = computed(() => booksStore.favoriteDirs);
const { copyPath, revealPath, requestDelete, editTags } = useItemActions({
  onDeleted: async (item) => {
    if (currentDir.value) {
      const dir = favoriteDirs.value.find((d) => d.path === currentDir.value.path);
      // 统一用规范化 key 做身份比较，不再混用 b.key（comic 的 canonKey 路径）
      // 与 b.path（media 的原始路径）：Windows 下大小写/分隔符不一致时，
      // 混用比较会漏删条目，导致 books.length 计数残留。
      const removedKey = canonKey(item.path || item.key);
      books.value = books.value.filter((b) => canonKey(b.key || b.path) !== removedKey);
      if (dir) {
        delete counts[dir.path];
        delete dirCoverSource[dir.path];
        loadCount(dir, sharedRows);
      }
    } else {
      // 总览态没有 currentDir：按 refreshLibraryForDelete 的 roots 过滤语义，
      // 找出包含（或等于）被删路径的收藏根，失效并重扫其计数——
      // 否则删除后计数要么永久 "…"（键被删但无人重扫），要么陈旧（guard 挡住回填）。
      // 删除已由 itemActions 完成 DB 同步，这里刷新一次索引行让重扫拿到最新状态。
      const sep = booksStore.platform === "windows" ? "\\" : "/";
      const deletedKey = canonKey(item.path || item.key);
      const rows = await loadIndexRows();
      for (const d of favoriteDirs.value) {
        const rootKey = canonKey(d.path);
        if (
          rootKey === deletedKey ||
          deletedKey.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep)
        ) {
          delete counts[d.path];
          delete dirCoverSource[d.path];
          loadCount(d, rows);
        }
      }
    }
  },
});
const counts = reactive({});
// 每个收藏分组对应的封面来源（目录自身的 group/pack 封面，或漫画目录第一本书的封面）
const dirCoverSource = reactive({});

// 索引行共享：同一轮内多个收藏夹的 loadCount/openDir 复用同一份 list_items，
// 避免每个目录一次全量 IPC。删除/收藏变更等 DB 变化后由调用方刷新。
let sharedRows = null;
const loadIndexRows = async () => {
  try {
    sharedRows = await invoke("list_items");
  } catch (error) {
    console.error("list_items failed:", error);
    sharedRows = null;
  }
  return sharedRows;
};
const rowsFor = (rows) => rows ?? sharedRows;

const currentDir = ref(null);
const books = ref([]);
const loading = ref(false);

const loadCount = async (dir, rows) => {
  if (counts[dir.path] !== undefined) return;
  try {
    // 扫描结果写回 SQLite 索引（含目录 mtime）：旧库没有 mtime 时首次全扫，
    // 写回后下次进入同一收藏夹即走 DB 快路径，不再整树 readDir。
    const result = await scanAndSyncFavorite(dir, rowsFor(rows));
    counts[dir.path] = result.count;
    const root = result.root;
    let source = null;
    if (root) {
      if (root.kind === "group") source = { key: root.path, kind: "group" };
      else if (root.kind === "video-folder" || root.kind === "image-folder" || root.kind === "media-folder") {
        source = { key: root.path, kind: root.kind };
      }
    }
    if (!source && result.comics.length) {
      source = { key: result.comics[0].key, kind: "comic" };
    }
    dirCoverSource[dir.path] = source;
    if (source) enqueueCover(source.key, true, source.kind);
  } catch (error) {
    console.error("LOADCOUNT-FAIL", dir.path, error);
    counts[dir.path] = 0;
  }
};

const dirCoverKey = (dir) => {
  const source = dirCoverSource[dir.path];
  return source ? canonKey(source.key) : "";
};

watch(
  () => booksStore.favoriteDirs.map((d) => d.path).join("\u0000"),
  async () => {
    // 只拉一次索引行，所有收藏夹的 loadCount 共享，避免每目录一次全量 list_items IPC
    const rows = await loadIndexRows();
    for (const d of booksStore.favoriteDirs) loadCount(d, rows);
  },
  { immediate: true }
);

const openDir = async (dir) => {
  // 过滤是会话态且跟随文件夹：切到另一个文件夹时回到「全部」，
  // 否则 A 文件夹的「≥4 星」会让 B 看起来空了。
  ui.setScoreFilter("display", 0);
  // 进入收藏夹：先把总览位置/锚点固化（供「返回收藏」时恢复），再清掉该目录残留
  // 快照，让每次进入目录从顶部开始。capture 只写记忆不停采，不影响目录内滚动记录。
  displayScroll.capture({ forceAnchor: true });
  displayScroll.clear({ stateKey: "display:dir", anchorKey: "display:dir" });
  loading.value = true;
  books.value = [];
  try {
    // 与 loadCount 相同：扫描结果写回索引（mtime），让下次进入走 DB 快路径
    const result = await scanAndSyncFavorite(dir, sharedRows);
    const root = result.root;
    const idByKey = new Map((sharedRows || []).map((r) => [canonKey(r.pathKey), r.id]));
    for (const c of result.comics) c.id = idByKey.get(canonKey(c.key)) || "";
    currentDir.value = { name: dir.name, path: dir.path };
    displayScroll.clear({ stateKey: "display:dir", anchorKey: "display:dir" });
    // 收藏根自身直接含媒体文件时（pack）：把文件展开成列表条目，与子目录、
    // 漫画一起展示——收藏页一律列表化展示，不再整包跳图包查看器。
    const fileNodes = (root?.files || []).map((f) => ({
      name: f.name,
      key: canonKey(f.path),
      path: f.path,
      dir: root.path,
      folder: dir.name,
      kind: isVideo(f.name) ? "video" : "image",
      ext: f.ext || "",
      count: 0,
      videoCount: isVideo(f.name) ? 1 : 0,
      imageCount: isVideo(f.name) ? 0 : 1,
      childCount: 0,
      children: [],
      files: [],
    }));
    const list = [...(root?.children || []), ...fileNodes];
    list.sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }));
    books.value = [...list, ...result.comics];
  } catch (error) {
    console.error("OPENDIR-FAIL", dir.path, error);
    books.value = [];
  } finally {
    loading.value = false;
    // 进入新收藏夹从顶部开始：总览滚深时浏览器按内容长度 clamp 的 scrollTop 不可靠，
    // 显式归零（后续 onActivated / backToFavs 的恢复不经过这里）。
    nextTick(() => {
      if (pageRef.value) pageRef.value.scrollTop = 0;
    });
    observeCovers();
  }
};

const backToFavs = ({ restore = true } = {}) => {
  currentDir.value = null;
  books.value = [];
  lazyCovers.reset();
  if (restore) {
    // 从目录返回总览：恢复到进入目录前浏览到的位置（openDir 时已固化 overview 锚点）
    void displayScroll.restoreAfterRender();
  }
};

// 侧边栏点击「收藏」：直接回到收藏文件夹总览顶部（清掉上次位置，不恢复）
watch(
  () => ui.navReset,
  () => {
    backToFavs({ restore: false });
    displayScroll.clear();
    nextTick(() => {
      if (pageRef.value) pageRef.value.scrollTop = 0;
    });
  }
);

const openBook = (book) => {
  displayScroll.checkpoint();
  if (book.kind === "comic") return openComic(book, { back: "shelf" });
  if (book.kind === "video") {
    return openVideo(book, { dir: book.dir || currentDir.value?.path, playlist: true });
  }
  if (book.kind === "image") return openImage(book);
  return openMediaPack(book);
};

const removeDir = async (dir) => {
  try {
    await booksStore.removeFavoriteDir(dir.path);
  } catch (error) {
    // 移除收藏失败（如 DB 忙）：收藏仍保留，不能丢计数
    console.error("remove favorite failed:", dir.path, error);
  }
  delete counts[dir.path];
  delete dirCoverSource[dir.path];
  // 移除失败时收藏仍在列表里：重扫回填计数，避免总览永久 "…"
  if (booksStore.favoriteDirs.some((d) => d.path === dir.path)) loadCount(dir, sharedRows);
};

const bookMap = new Map();
const plateMap = new Map();
const rebuildMaps = () => {
  bookMap.clear();
  plateMap.clear();
  for (const b of books.value) bookMap.set(b.key, b);
  for (const d of favoriteDirs.value) plateMap.set(d.path, d);
};
watch([books, favoriteDirs], rebuildMaps, { immediate: true });

const openPlateMenu = (dir, x, y, trigger) => {
  openContextMenu({
    x,
    y,
    trigger,
    items: buildItemMenu({
      item: dir,
      // 收藏目录是容器，不参与标签：结果 SQL 已排除 kind='favorite'，
      // 菜单不再提供入口，避免「打了标签却永远查不到」。
      showTags: false,
      isAndroid: booksStore.platform === "android",
      isDir: true,
      actions: { copyPath, editTags, revealPath, requestDelete },
      open: { icon: "folder", onOpen: () => openDir(dir) },
      extra: [
        {
          id: "unfav",
          label: "取消收藏",
          icon: "star",
          onSelect: () => {
            closeContextMenu();
            removeDir(dir);
          },
        },
      ],
    }),
  });
};

const openBookMenu = (book, x, y, trigger) => {
  // 只有目录类条目（收藏分组/图包/媒体夹）删除时按整目录递归删，
  // 单文件视频/图片按文件删
  const isDir = ["group", "pack", "video-folder", "image-folder", "media-folder"].includes(book.kind);
  openContextMenu({
    x,
    y,
    trigger,
    items: buildItemMenu({
      item: book,
      isAndroid: booksStore.platform === "android",
      isDir,
      actions: { copyPath, editTags, revealPath, requestDelete },
      open: {
        icon: book.kind === "comic" ? "book-open" : "play",
        onOpen: () => openBook(book),
      },
    }),
  });
};

const onFavContextMenu = (e) => {
  e.preventDefault();
  e.stopPropagation();
  const cell = e.target?.closest?.(".plate, .book-cell");
  const key = cell?.dataset?.key;
  const hit = key ? (cell?.classList.contains("plate") ? plateMap.get(key) : bookMap.get(key)) : null;
  if (hit) {
    if (currentDir.value) openBookMenu(hit, e.clientX, e.clientY, cell);
    else openPlateMenu(hit, e.clientX, e.clientY, cell);
  } else {
    openGenericMenu(e.clientX, e.clientY);
  }
};

const longPress = useCellLongPress({
  selector: ".plate, .book-cell",
  resolveHit: (cell) =>
    cell.classList.contains("plate") ? plateMap.get(cell.dataset.key) : bookMap.get(cell.dataset.key),
  onHit: (hit, x, y, cell) => {
    if (currentDir.value) openBookMenu(hit, x, y, cell);
    else openPlateMenu(hit, x, y, cell);
  },
  onEmpty: (x, y) => openGenericMenu(x, y),
});

// 目录类条目（收藏分组/图包/媒体夹）不做后台批量预取：group 提取成本高，
// 滚动到可视区时由 IntersectionObserver 按需入队（与 FileBrowser 的 !isDir 过滤一致）。
const DIR_KINDS = new Set(["group", "pack", "video-folder", "image-folder", "media-folder"]);

const lazyCovers = useLazyCovers({
  selector: ".fav-page .book-cover, .fav-page .media-cover",
  prefetch: () => {
    prefetchCovers(books.value.filter((b) => !DIR_KINDS.has(b.kind)));
  },
});
const observeCovers = () => lazyCovers.observe();

const pageRef = ref(null);

// 锚点按上下文区分：收藏夹总览（overview）与文件夹内书架（dir）各自独立记录，
// 避免切换上下文时错位。
const scrollAnchorKey = () => (currentDir.value ? "display:dir" : "display:overview");
const displayScroll = createScrollRestorer({
  element: () => pageRef.value,
  stateKey: scrollAnchorKey,
  anchorKey: scrollAnchorKey,
  anchorSelector: ".plate[data-key], .book-cell[data-key]",
});
const onPageScroll = () => displayScroll.capture();

watch(books, (list) => {
  // 列表首次填充后延后标记，其余进入文件夹时列表直接出现、不再重播入场动画
  if (list.length) markEntrancePlayed("display.folder");
  observeCovers();
});

onMounted(() => {
  pageRef.value?.addEventListener("scroll", onPageScroll, { passive: true });
  // 收藏夹总览的入场动画只在首次挂载播一次，返回总览时直接出现
  markEntrancePlayed("display.overview");
});

onActivated(async () => {
  // 系统返回键接管：打开某个收藏夹子目录时，返回键先回到收藏总览
  // （由 main.js 的 __handleAndroidBack 优先调用）。
  window.__dirBack = () => {
    if (currentDir.value) {
      backToFavs();
      return true;
    }
    return false;
  };
  await displayScroll.restoreAfterRender();
  observeCovers();
});

onDeactivated(() => {
  closeContextMenu();
  // 已由入口预先冻结时会复用快照；其它离开路径在仍可见时补存一次。
  displayScroll.checkpoint();
  lazyCovers.reset();
  window.__dirBack = undefined;
});

onUnmounted(() => {
  pageRef.value?.removeEventListener("scroll", onPageScroll);
  lazyCovers.reset();
});

const totalBooks = computed(() =>
  favoriteDirs.value.reduce((acc, d) => acc + (counts[d.path] || 0), 0)
);

/* ===== 评分下限过滤（只作用于文件夹内的书架） ===== */
// 只筛有评分的单本书/单文件目录；目录类条目（group/pack）在扫描产物里没有稳定
// 路径评分语义，但它们的 key 也就是目录路径，评了分一样能筛到。
const ratings = useRatings();
const scoreFilter = computed({
  get: () => ui.scoreFilterOf("display"),
  set: (stars) => ui.setScoreFilter("display", stars),
});
const hasScoredBooks = computed(() =>
  books.value.some((b) => ratings.scoreOf(b.key) > 0)
);
// 清掉当前文件夹最后一条评分时触发器消失；下限留在会话态会让下次新增评分沿用旧值。
watch(hasScoredBooks, (has) => {
  if (!has && scoreFilter.value !== 0) scoreFilter.value = 0;
});
const visibleBooks = computed(() => {
  const min = starsToScore(scoreFilter.value);
  // 当前文件夹一条评分都没有时不筛、也不显示过滤条，避免点档位必空的死胡同。
  if (!min || !hasScoredBooks.value) return books.value;
  return books.value.filter((b) => matchesMin(ratings.scoreOf(b.key), min));
});

</script>

<template>
  <div
    class="fav-page"
    ref="pageRef"
    @contextmenu="onFavContextMenu"
    @touchstart="longPress.onTouchStart"
    @touchmove="longPress.onTouchMove"
    @touchend="longPress.onTouchEnd"
    @touchcancel="longPress.onTouchCancel"
  >
    <!-- 文件夹内的书架 -->
    <template v-if="currentDir">
      <section class="shelf-hero shelf-hero--inner reveal">
        <button class="back-btn" @click="backToFavs">
          <Icon id="arrow-left" :size="16" />
          <span>返回收藏</span>
        </button>
        <div class="hero-titles">
          <div class="kicker">COLLECTION / {{ String(favoriteDirs.findIndex(d => d.name === currentDir.name) + 1).padStart(2, "0") }}</div>
          <h1 class="hero-title">{{ currentDir.name }}</h1>
        </div>
        <div class="hero-meta mono" v-if="!loading">
          <span class="hero-meta-stats">{{ books.length }} 个条目</span>
          <ScoreFilter
            v-if="hasScoredBooks"
            v-model="scoreFilter"
            :matched="visibleBooks.length"
            :total="books.length"
          />
        </div>
      </section>

      <div v-if="loading" class="grid-loading">
        <div v-for="i in 10" :key="i" class="cover-skeleton"></div>
      </div>
      <template v-else-if="books.length">
        <ul v-if="visibleBooks.length" class="book-grid">
          <!-- 目录类封面不重复显示所属收藏名 -->
          <CoverCell
            v-for="(book, i) in visibleBooks"
            :key="book.key"
            :item="book"
            :src="covers[book.key]"
            :folder="book.kind === 'comic' ? book.folder : ''"
            :meta="settings.showSource"
            :index="i"
            :progress="readingProgressOf(book)"
            :score="ratings.scoreOf(book.key)"
            :class="{ reveal: entranceActive('display.folder') }"
            :style="entranceActive('display.folder') ? { animationDelay: `${Math.min(i * 40, 500)}ms` } : undefined"
            @click="longPress.onCellClick(() => openBook(book))"
          />
        </ul>
        <div v-else class="empty-state">
          <Icon id="star" :size="34" />
          <p class="empty-title">没有 ≥ {{ scoreFilter }} 星的条目</p>
          <p class="empty-sub">右键或长按任意条目可打分</p>
          <button class="empty-cta" @click="scoreFilter = 0">
            <span>显示全部</span>
            <Icon id="arrow-right" :size="15" />
          </button>
        </div>
      </template>
      <div v-else class="empty-state">
        <Icon id="book-open" :size="36" />
        <p>这个文件夹里没有内容</p>
      </div>
    </template>

    <!-- 收藏夹总览 -->
    <template v-else>
      <section class="shelf-hero reveal">
        <div class="hero-titles">
          <div class="kicker">02 / COLLECTION · 收藏</div>
          <h1 class="hero-title">收藏</h1>
          <p class="hero-sub">朝闻道 · 私人阅读档案</p>
        </div>
        <div class="hero-meta mono">
          <span>{{ favoriteDirs.length }} 收藏</span>
          <i></i>
          <span>{{ totalBooks }} 部作品</span>
        </div>
      </section>

      <div v-if="!favoriteDirs.length" class="empty-state">
        <Icon id="star" :size="40" />
        <p class="empty-title">还没有收藏</p>
        <p class="empty-sub">前往「文件夹预览」浏览漫画文件夹，点亮收藏后会出现在这里</p>
        <button class="empty-cta" @click="router.push('/browse')">
          <span>去文件夹预览</span>
          <Icon id="arrow-right" :size="15" />
        </button>
      </div>

      <ul v-else class="plate-grid">
        <li
          v-for="(dir, i) in favoriteDirs"
          :key="dir.path"
          class="plate"
          :class="{ reveal: entranceActive('display.overview') }"
          tabindex="-1"
          :data-key="dir.path"
          :style="entranceActive('display.overview') ? { animationDelay: `${Math.min(i * 60, 600)}ms` } : undefined"
          @click="longPress.onCellClick(() => openDir(dir))"
        >
          <div class="plate-art">
            <img
              v-if="covers[dirCoverKey(dir)]"
              :src="covers[dirCoverKey(dir)]"
              class="plate-cover"
              alt=""
              loading="lazy"
              decoding="async"
            />
            <template v-else>
              <span class="plate-art-no mono">{{ String(i + 1).padStart(2, "0") }}</span>
              <Icon id="folder" :size="34" class="plate-ico" :stroke-width="1.75" />
              <span class="plate-art-line"></span>
            </template>
          </div>
          <div class="plate-body">
            <div class="plate-name"><n-ellipsis :tooltip="false">{{ dir.name }}</n-ellipsis></div>
            <div class="plate-count mono">{{ counts[dir.path] === undefined ? "…" : counts[dir.path] }} ENTRIES</div>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped lang="scss" src="./Display.scss"></style>
