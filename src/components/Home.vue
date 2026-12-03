<script setup>
import { useBooks } from "../store/loadBooks";
import { useSettings } from "../store/settings";
import { useUI } from "../store/ui";
import {
  covers,
  canonKey,
  scrollMemory,
  prefetchCovers,
  libraryVersion,
} from "../store/browserCache";
import { byName, kindOfRow, nodeShape } from "../utils/libraryView";
import { openComic, openLibraryItem, openMediaPack } from "../utils/open";
import { scanAndSyncFavorite } from "../utils/mediaScan";
import { entranceActive, markEntrancePlayed } from "../utils/entranceOnce";
import { createScrollRestorer } from "../utils/scrollAnchor";
import { invoke } from "@tauri-apps/api/core";
import { closeContextMenu, openContextMenu, openGenericMenu } from "../utils/contextMenu";
import { buildItemMenu } from "../utils/itemMenu";
import { useItemActions } from "../utils/itemActions";
import { useCellLongPress } from "../utils/longPress";
import { useLazyCovers } from "../utils/lazyCovers";
import Icon from "./Icon.vue";
import CoverCell from "./CoverCell.vue";

defineOptions({ name: "Home" });

const booksStore = useBooks();
const settings = useSettings();
const ui = useUI();
const router = useRouter();

const favoriteDirs = computed(() => booksStore.favoriteDirs);
const { copyPath, revealPath, requestDelete, editTags } = useItemActions();

// 聚合类型：hub = 双卡片主界面；comics = 全量漫画；media = 影视图集
const mode = ref("hub");
const comics = ref([]);
const media = ref([]);
const mediaGroups = ref([]);
const scanning = ref(false);
const pageRef = ref(null);
const homeScrollKey = () => `home:${mode.value}`;
const homeScroll = createScrollRestorer({
  element: () => pageRef.value,
  stateKey: () => mode.value,
  anchorKey: homeScrollKey,
  memory: scrollMemory,
  anchorSelector: ".book-cell[data-key]",
});
// 骨架屏/异步扫描会让 scrollHeight 暂时塌缩；快照必须在切换前冻结，不能事后回读。
const freezeHomeScroll = () => homeScroll.checkpoint();
const restorePageScroll = (snapshot) => homeScroll.restoreAfterRender({ snapshot });
// 首次进入时保留少量错峰动画作为视觉反馈，避免让整本书库同时运行动画。
const ENTRANCE_CARD_LIMIT = 24;
const shouldReveal = (index, key) => entranceActive(key) && index < ENTRANCE_CARD_LIMIT;

// 冷路径（空库/索引未初始化/读取失败）：重扫全部收藏夹写回索引，再统一从
// 索引行重建视图。视图模型只保留 applyLibrary 一份，扫描结果不再单独拼一遍，
// 避免两条路径的展开语义（收藏根为媒体包时展开子目录 + 直接媒体）各写一遍。
const scanAll = async () => {
  const dirs = favoriteDirs.value;
  let rows = null;
  try {
    rows = await invoke("list_items");
  } catch (error) {
    console.error("list_items failed:", error);
  }
  await Promise.all(
    dirs.map((dir) =>
      scanAndSyncFavorite(dir, rows).catch((error) => {
        console.error("scan failed:", dir.path, error);
      })
    )
  );
  // 这里只重建视图，不向上抛：scanAll 也是 loadLibrary 失败后的兜底路径，
  // 再抛会让兜底本身变成未捕获的 rejection。
  try {
    applyLibrary(await invoke("list_items"));
  } catch (error) {
    console.error("reload library rows failed:", error);
  }
};

// Rebuild the in-memory view model (comics / media / mediaGroups) from DB rows.
const applyLibrary = (rows) => {
  const comicMap = new Map();
  const groups = [];
  const favRows = rows.filter((r) => r.kind === "favorite");
  for (const dir of favoriteDirs.value) {
    const favKey = canonKey(dir.path);
    const favRow = favRows.find((r) => r.pathKey === favKey);
    if (!favRow) continue;
    if (favRow.mediaType) {
      // 收藏根自身直接含媒体（pack）：展开为 子目录 + 直接媒体文件 条目，
      // 与 scanAll 的展开语义一致（聚合内容而非收藏夹本身）
      const items = rows
        .filter(
          (r) =>
            r.parentPath === favKey &&
            (r.kind === "pack" || r.kind === "group" || r.kind === "video" || r.kind === "image")
        )
        .map((r) => {
          if (r.kind === "video" || r.kind === "image") {
            return nodeShape(r, dir.name, r.kind, r.ext || "video");
          }
          const k = kindOfRow(r);
          return nodeShape(r, dir.name, k.kind, k.ext);
        });
      if (!items.length) continue;
      groups.push({ path: dir.path, name: dir.name, items, compact: true });
      continue;
    }
    const items = rows
      .filter((r) => r.parentPath === favKey && (r.kind === "pack" || r.kind === "group"))
      .map((r) => {
        const k = kindOfRow(r);
        return nodeShape(r, dir.name, k.kind, k.ext);
      });
    if (!items.length) continue;
    groups.push({ path: dir.path, name: dir.name, items, compact: false });
  }
  for (const r of rows) {
    if (r.kind !== "comic" || !r.folder) continue;
    comicMap.set(r.pathKey, {
      name: r.name,
      key: r.pathKey,
      path: r.pathKey,
      ext: r.ext || "",
      kind: "comic",
      folder: r.folder,
      dir: r.parentPath || r.pathKey,
    });
  }
  comics.value = Array.from(comicMap.values()).sort(byName);
  mediaGroups.value = groups.sort(byName);
  media.value = groups.flatMap((g) => g.items).sort(byName);
};

// Startup: read the library from SQLite. Only scan + sync when the DB is
// empty or a favorite is not in it yet (e.g. right after adding one).
const loadLibrary = async () => {
  const restorePoint = freezeHomeScroll();
  scanning.value = true;
  try {
    const [rows, meta] = await Promise.all([invoke("list_items"), invoke("library_meta")]);
    // Empty DB, or a DB that only has the legacy import (never scanned yet):
    // do a full scan + sync. Otherwise restore straight from SQLite.
    if (!rows.length || !meta.synced) {
      await scanAll();
    } else {
      applyLibrary(rows);
      const favRows = rows.filter((r) => r.kind === "favorite");
      const stale = favoriteDirs.value.filter((d) => {
        const row = favRows.find((r) => r.pathKey === canonKey(d.path));
        // 收藏夹行不存在，或从未被扫描过（created_at == updated_at，比如刚
        // add_favorite 只建了行、还没扫内容）→ 需要补扫。
        return !row || row.updatedAt === row.createdAt;
      });
      if (stale.length) {
        // 只补扫新增的收藏夹，不要全库重扫：其余收藏夹 mtime 未变时
        // scanFavoriteTree 直接走 DB 快路径，不做深层 readDir。
        for (const dir of stale) {
          try {
            await scanAndSyncFavorite(dir);
          } catch (error) {
            console.error("scan failed:", dir.path, error);
          }
        }
        const freshRows = await invoke("list_items");
        applyLibrary(freshRows);
      }
    }
  } catch (error) {
    console.error("load library failed:", error);
    await scanAll();
  } finally {
    scanning.value = false;
  }
  observeCovers();
  await restorePageScroll(restorePoint);
};

watch(
  () => favoriteDirs.value.map((d) => d.path).join("\u0000"),
  () => loadLibrary(),
  { immediate: true }
);

let lastLibraryVersion = libraryVersion.value;
watch(
  () => libraryVersion.value,
  (v) => {
    if (v === lastLibraryVersion) return;
    lastLibraryVersion = v;
    loadLibrary();
  }
);

const enter = (kind) => {
  mode.value = kind;
  // 进入新模式从顶部开始，并清掉该模式此前可能残留的快照。
  homeScroll.clear();
  // 聚合列表只在首次进入该模式时播入场动画，之后切换/返回直接出现
  markEntrancePlayed("home." + kind);
  // observeCovers 内部会 unobserveAll + 重启对应模式的 prefetch，无需手动 reset
  nextTick(() => observeCovers());
};

const backToHub = () => {
  mode.value = "hub";
  homeScroll.clear();
  lazyCovers.reset();
};

// 侧边栏点击「主界面」：无论当前在漫画/视频聚合页，直接回到双卡片
watch(
  () => ui.navReset,
  () => {
    mode.value = "hub";
    homeScroll.clear();
    lazyCovers.reset();
    nextTick(() => {
      if (pageRef.value) pageRef.value.scrollTop = 0;
    });
  }
);

const openBook = (book) => {
  freezeHomeScroll();
  return openComic(book);
};

const openMediaGroup = (group) => {
  freezeHomeScroll();
  return openMediaPack({ key: canonKey(group.path), path: group.path, name: group.name });
};

// 聚合内容里的条目可能是子文件夹（pack/group）、单文件视频或单张图片；
// 打开路由由 open.js 按 kind 分派。
const openMedia = (item) => {
  freezeHomeScroll();
  return openLibraryItem(item);
};

/* ===== 封面懒加载（与书架共用缓存队列） ===== */
/* ===== 右键/长按自定义菜单 ===== */
const cardMap = new Map();
const rebuildCardMap = () => {
  cardMap.clear();
  for (const book of comics.value) cardMap.set(book.key, { item: book, kind: "comic" });
  for (const m of media.value) cardMap.set(m.key, { item: m, kind: "media" });
};
watch([comics, media], rebuildCardMap);

const longPress = useCellLongPress({
  selector: ".book-cell",
  resolveHit: (cell) => cardMap.get(cell.dataset.key) || null,
  onHit: (hit, x, y) => openItemMenu(hit.item, hit.kind, x, y),
  onEmpty: (x, y) => openGenericMenu(x, y),
});

const onHomeContextMenu = (e) => {
  e.preventDefault();
  e.stopPropagation();
  const cell = e.target?.closest?.(".book-cell");
  const key = cell?.dataset?.key;
  const found = key ? cardMap.get(key) : null;
  if (found) openItemMenu(found.item, found.kind, e.clientX, e.clientY);
  else openGenericMenu(e.clientX, e.clientY);
};

const openItemMenu = (item, kind, x, y) => {
  openContextMenu({
    x,
    y,
    items: buildItemMenu({
      item,
      isAndroid: booksStore.platform === "android",
      isDir: kind === "media",
      actions: { copyPath, editTags, revealPath, requestDelete },
      open: {
        icon: kind === "comic" ? "book-open" : "play",
        onOpen: () => (kind === "comic" ? openBook(item) : openMedia(item)),
      },
    }),
  });
};

const lazyCovers = useLazyCovers({
  selector: ".home-page .book-cover, .home-page .media-cover",
  prefetch: () => {
    if (mode.value === "comics") prefetchCovers(comics.value);
    else if (mode.value === "media") prefetchCovers(media.value);
  },
});
const observeCovers = () => lazyCovers.observe();

const onPageScroll = () => homeScroll.capture();

onMounted(() => {
  pageRef.value?.addEventListener("scroll", onPageScroll, { passive: true });
  // 主界面（hub）入场动画只在首次挂载播一次，返回主界面时直接出现
  markEntrancePlayed("home.hub");
});

onActivated(() => {
  // 系统返回键接管：在漫画/媒体聚合视图时，返回键先回到 hub 双卡片
  // （由 main.js 的 __handleAndroidBack 优先调用）。
  window.__dirBack = () => {
    if (mode.value !== "hub") {
      backToHub();
      return true;
    }
    return false;
  };
  restorePageScroll();
  observeCovers();
});

onDeactivated(() => {
  closeContextMenu();
  // 如果点击入口时已保存过，checkpoint 会复用那份快照，避免隐藏后的 0 覆盖它。
  freezeHomeScroll();
  lazyCovers.reset();
  window.__dirBack = undefined;
});

onUnmounted(() => {
  pageRef.value?.removeEventListener("scroll", onPageScroll);
  lazyCovers.reset();
});

</script>

<template>
  <div
    class="home-page"
    ref="pageRef"
    @contextmenu="onHomeContextMenu"
    @touchstart="longPress.onTouchStart"
    @touchmove="longPress.onTouchMove"
    @touchend="longPress.onTouchEnd"
    @touchcancel="longPress.onTouchCancel"
  >
    <!-- 主界面：全量聚合中心入口 -->
    <template v-if="mode === 'hub'">
      <section class="shelf-hero" :class="{ reveal: entranceActive('home.hub') }">
        <div class="hero-titles">
          <div class="kicker">01 / HOME · 聚合中心</div>
          <h1 class="hero-title">主界面</h1>
          <p class="hero-sub">朝闻道 · 私人阅读档案</p>
        </div>
        <div class="hero-meta mono">
          <span>{{ favoriteDirs.length }} 收藏</span>
          <i></i>
          <span>{{ scanning ? "…" : comics.length }} 部作品</span>
        </div>
      </section>

      <div class="hub-grid">
        <button
          class="hub-card hub-card--comic"
          :class="{ reveal: entranceActive('home.hub') }"
          :style="entranceActive('home.hub') ? { animationDelay: '0ms' } : undefined"
          @click="enter('comics')"
        >
          <div class="hub-art">
            <span class="hub-art-no mono">A — 01</span>
            <span class="hub-art-glyph" aria-hidden="true">漫</span>
            <span class="hub-art-tile">
              <Icon id="book-open" :size="38" class="hub-ico" :stroke-width="1.5" />
            </span>
            <span class="hub-art-line"></span>
          </div>
          <div class="hub-body">
            <div class="hub-kicker mono">
              <span>COMICS</span>
              <i></i>
              <span>全集</span>
            </div>
            <div class="hub-name">漫画</div>
            <p class="hub-desc">所有收藏的漫画，在这里一册不落</p>
            <div class="hub-foot">
              <div class="hub-stats mono">
                <span class="hub-num">{{ scanning ? "…" : comics.length }}</span>
                <span class="hub-stat-label">部作品</span>
                <i></i>
                <span class="hub-num">{{ favoriteDirs.length }}</span>
                <span class="hub-stat-label">个收藏夹</span>
              </div>
              <span class="hub-go"><Icon id="arrow-right" :size="17" /></span>
            </div>
          </div>
        </button>

        <button
          class="hub-card hub-card--media"
          :class="{ reveal: entranceActive('home.hub') }"
          :style="entranceActive('home.hub') ? { animationDelay: '110ms' } : undefined"
          @click="enter('media')"
        >
          <div class="hub-art">
            <span class="hub-art-no mono">B — 02</span>
            <span class="hub-art-glyph" aria-hidden="true">影</span>
            <span class="hub-art-tile">
              <Icon id="film" :size="38" class="hub-ico" :stroke-width="1.5" />
            </span>
            <span class="hub-art-line"></span>
          </div>
          <div class="hub-body">
            <div class="hub-kicker mono">
              <span>MEDIA</span>
              <i></i>
              <span>放映</span>
            </div>
            <div class="hub-name">影视图集</div>
            <p class="hub-desc">影像与图集，一页尽览</p>
            <div class="hub-foot">
              <div class="hub-stats mono">
                <span class="hub-num">{{ scanning ? "…" : media.length }}</span>
                <span class="hub-stat-label">部作品</span>
                <i></i>
                <span class="hub-num">{{ mediaGroups.length }}</span>
                <span class="hub-stat-label">个目录</span>
              </div>
              <span class="hub-go"><Icon id="arrow-right" :size="17" /></span>
            </div>
          </div>
        </button>
      </div>
    </template>

    <!-- 聚合视图 -->
    <template v-else>
      <section class="shelf-hero shelf-hero--inner" :class="{ reveal: entranceActive('home.' + mode) }">
        <button class="back-btn" @click="backToHub">
          <Icon id="arrow-left" :size="16" />
          <span>返回主界面</span>
        </button>
        <div class="hero-titles">
          <div class="kicker">
            {{ mode === "comics" ? "01 / COMICS · 全量书库" : "01 / MEDIA · 影像图集" }}
          </div>
          <h1 class="hero-title">{{ mode === "comics" ? "漫画" : "影视图集" }}</h1>
        </div>
        <div class="hero-meta mono" v-if="!scanning">
          <span>{{ (mode === "comics" ? comics : media).length }} {{ mode === "comics" ? "部作品" : "个作品" }}</span>
          <i></i>
          <span>来自 {{ favoriteDirs.length }} 个收藏夹</span>
        </div>
      </section>

      <div v-if="scanning" class="grid-loading">
        <div v-for="i in 10" :key="i" class="cover-skeleton"></div>
      </div>

      <!-- 漫画全量网格 -->
      <ul v-else-if="mode === 'comics' && comics.length" class="book-grid">
        <CoverCell
          v-for="(book, i) in comics"
          :key="book.key"
          :item="book"
          :src="covers[book.key]"
          :folder="book.folder"
          :meta="settings.showSource"
          :index="i"
          :ellipsis="false"
          :class="{ reveal: shouldReveal(i, 'home.comics') }"
          :style="shouldReveal(i, 'home.comics') ? { animationDelay: `${Math.min(i * 36, 500)}ms` } : undefined"
          @click="longPress.onCellClick(() => openBook(book))"
        />
      </ul>

      <!-- 影视图集聚合：按收藏夹分组展示 -->
      <div v-else-if="mode === 'media' && mediaGroups.length" class="media-grouped">
        <section
          v-for="(group, g) in mediaGroups"
          :key="group.path"
          class="media-group"
          :class="{ 'is-compact': group.compact }"
        >
          <div v-if="!group.compact" class="media-group-head">
            <button class="media-group-folder" @click="openMediaGroup(group)">
              <Icon id="folder" :size="18" />
              <span class="media-group-name">{{ group.name }}</span>
              <span class="media-group-count mono">{{ group.items.length }} 个作品</span>
              <Icon id="chevron-right" :size="16" />
            </button>
          </div>
          <ul class="book-grid">
            <CoverCell
              v-for="(item, i) in group.items"
              :key="item.key"
              :item="item"
              :src="covers[item.key]"
              :folder="group.name"
              :meta="settings.showSource"
              :index="i"
              :class="{ reveal: entranceActive('home.media') }"
              :style="entranceActive('home.media') ? { animationDelay: `${Math.min((g * 8 + i) * 36, 500)}ms` } : undefined"
              @click="longPress.onCellClick(() => openMedia(item))"
            />
          </ul>
        </section>
      </div>

      <!-- 空状态 -->
      <div v-else class="empty-state">
        <Icon :id="mode === 'comics' ? 'book-open' : 'film'" :size="38" />
        <p class="empty-title">{{ mode === "comics" ? "还没有收藏的漫画" : "还没有影视图集" }}</p>
        <p class="empty-sub">
          {{
            mode === "comics"
              ? "前往「文件夹预览」浏览漫画目录，点亮收藏后会自动出现在这里"
              : "在「文件夹预览」收藏包含影像或图包的目录，它们便会出现在这里"
          }}
        </p>
        <button class="empty-cta" @click="router.push('/browse')">
          <span>去浏览</span>
          <Icon id="arrow-right" :size="15" />
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss" src="./Home.scss"></style>
