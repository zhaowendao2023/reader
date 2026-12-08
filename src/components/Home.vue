<script setup>
import { useBooks } from "../store/loadBooks";
import { useSettings } from "../store/settings";
import { useUI } from "../store/ui";
import { covers, canonKey, scrollMemory, prefetchCovers } from "../store/browserCache";
import { openComic, openLibraryItem, openMediaPack } from "../utils/open";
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
import { useHomeLibrary } from "../utils/homeLibrary";
import { readingProgressOf } from "../utils/progress";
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
// 顶栏「最近」要按当前视图收窄范围，状态必须能被其它组件读到。
watch(
  mode,
  (value) => {
    ui.homeMode = value;
  },
  { immediate: true }
);
const pageRef = ref(null);
const homeScrollKey = () => `home:${mode.value}`;
const homeScroll = createScrollRestorer({
  element: () => pageRef.value,
  stateKey: () => mode.value,
  anchorKey: homeScrollKey,
  memory: scrollMemory,
  anchorSelector: ".book-cell[data-key]",
});
const freezeHomeScroll = () => homeScroll.checkpoint();
const restorePageScroll = (snapshot) => homeScroll.restoreAfterRender({ snapshot });
// 首次进入时保留少量错峰动画作为视觉反馈，避免让整本书库同时运行动画。
const ENTRANCE_CARD_LIMIT = 24;
const shouldReveal = (index, key) => entranceActive(key) && index < ENTRANCE_CARD_LIMIT;

/* ===== 库数据（扫描 → 落库 → 建视图，见 utils/homeLibrary）===== */
// 数据首轮回填后才调用 observeCovers / 恢复滚动，届时下方 lazyCovers 已初始化。
const { comics, media, mediaGroups, scanning } = useHomeLibrary({
  favoriteDirs: () => favoriteDirs.value,
  freezeScroll: freezeHomeScroll,
  restoreScroll: restorePageScroll,
  observeCovers: () => observeCovers(),
});

// 双卡片：两张卡的结构与类名完全一致，差异只有编号/字形/图标/文案/统计。
// 写成数据而不是两段模板，避免改一处漏一处。
const hubCards = computed(() => [
  {
    key: "comic",
    variant: "comic",
    no: "A — 01",
    glyph: "漫",
    icon: "book-open",
    kicker: "COMICS",
    kickerNote: "全集",
    title: "漫画",
    desc: "所有收藏的漫画，在这里一册不落",
    count: comics.value.length,
    countUnit: "部作品",
    extra: favoriteDirs.value.length,
    extraUnit: "个收藏夹",
    delay: "0ms",
    target: "comics",
  },
  {
    key: "media",
    variant: "media",
    no: "B — 02",
    glyph: "影",
    icon: "film",
    kicker: "MEDIA",
    kickerNote: "放映",
    title: "影视图集",
    desc: "影像与图集，一页尽览",
    count: media.value.length,
    countUnit: "部作品",
    extra: mediaGroups.value.length,
    extraUnit: "个目录",
    delay: "110ms",
    target: "media",
  },
]);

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

/* ===== 评分下限过滤（只作用于漫画全量网格） ===== */
const ratings = useRatings();
// 点数即下限：点 3 星 → 留下 ≥3 星的条目（含 3.5），未评分的一律不出现。
const scoreFilter = computed({
  get: () => ui.scoreFilterOf("home"),
  set: (stars) => ui.setScoreFilter("home", stars),
});
const hasScoredComics = computed(() =>
  comics.value.some((c) => ratings.scoreOf(c.key) > 0)
);
// 清掉最后一条评分时触发器会消失；下限若留在会话态里，下次新增评分会意外沿用旧值。
watch(hasScoredComics, (has) => {
  if (!has && scoreFilter.value !== 0) scoreFilter.value = 0;
});
const visibleComics = computed(() => {
  const min = starsToScore(scoreFilter.value);
  // 一条评分都没有时不筛、也不显示过滤条：否则点任何档位都是死胡同。
  if (!min || !hasScoredComics.value) return comics.value;
  return comics.value.filter((c) => matchesMin(ratings.scoreOf(c.key), min));
});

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
  onHit: (hit, x, y, cell) => openItemMenu(hit.item, hit.kind, x, y, cell),
  onEmpty: (x, y) => openGenericMenu(x, y),
});

const onHomeContextMenu = (e) => {
  e.preventDefault();
  e.stopPropagation();
  const cell = e.target?.closest?.(".book-cell");
  const key = cell?.dataset?.key;
  const found = key ? cardMap.get(key) : null;
  if (found) openItemMenu(found.item, found.kind, e.clientX, e.clientY, cell);
  else openGenericMenu(e.clientX, e.clientY);
};

const openItemMenu = (item, kind, x, y, trigger) => {
  openContextMenu({
    x,
    y,
    trigger,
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
          v-for="card in hubCards"
          :key="card.key"
          class="hub-card"
          :class="[`hub-card--${card.variant}`, { reveal: entranceActive('home.hub') }]"
          :style="entranceActive('home.hub') ? { animationDelay: card.delay } : undefined"
          @click="enter(card.target)"
        >
          <div class="hub-art">
            <span class="hub-art-no mono">{{ card.no }}</span>
            <span class="hub-art-glyph" aria-hidden="true">{{ card.glyph }}</span>
            <span class="hub-art-tile">
              <Icon :id="card.icon" :size="38" class="hub-ico" :stroke-width="1.5" />
            </span>
            <span class="hub-art-line"></span>
          </div>
          <div class="hub-body">
            <div class="hub-kicker mono">
              <span>{{ card.kicker }}</span>
              <i></i>
              <span>{{ card.kickerNote }}</span>
            </div>
            <div class="hub-name">{{ card.title }}</div>
            <p class="hub-desc">{{ card.desc }}</p>
            <div class="hub-foot">
              <div class="hub-stats mono">
                <span class="hub-num">{{ scanning ? "…" : card.count }}</span>
                <span class="hub-stat-label">{{ card.countUnit }}</span>
                <i></i>
                <span class="hub-num">{{ card.extra }}</span>
                <span class="hub-stat-label">{{ card.extraUnit }}</span>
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
          <span class="hero-meta-stats">
            <span>{{ (mode === "comics" ? comics : media).length }} {{ mode === "comics" ? "部作品" : "个作品" }}</span>
            <i></i>
            <span>来自 {{ favoriteDirs.length }} 个收藏夹</span>
          </span>
          <!-- 评分筛选只在漫画全量视图挂；hub / media 保持原样 -->
          <ScoreFilter
            v-if="mode === 'comics' && hasScoredComics"
            v-model="scoreFilter"
            :matched="visibleComics.length"
            :total="comics.length"
          />
        </div>
      </section>

      <div v-if="scanning" class="grid-loading">
        <div v-for="i in 10" :key="i" class="cover-skeleton"></div>
      </div>

      <!-- 漫画全量网格 -->
      <template v-else-if="mode === 'comics' && comics.length">
        <ul v-if="visibleComics.length" class="book-grid">
          <CoverCell
            v-for="(book, i) in visibleComics"
            :key="book.key"
            :item="book"
            :src="covers[book.key]"
            :folder="book.folder"
            :meta="settings.showSource"
            :index="i"
            :ellipsis="false"
            :progress="readingProgressOf(book)"
            :score="ratings.scoreOf(book.key)"
            :class="{ reveal: shouldReveal(i, 'home.comics') }"
            :style="shouldReveal(i, 'home.comics') ? { animationDelay: `${Math.min(i * 36, 500)}ms` } : undefined"
            @click="longPress.onCellClick(() => openBook(book))"
          />
        </ul>
        <!-- 筛完为空是过滤的正常结果，不是库空了：给出清筛选的出口 -->
        <div v-else class="empty-state">
          <Icon id="star" :size="34" />
          <p class="empty-title">没有 ≥ {{ scoreFilter }} 星的条目</p>
          <p class="empty-sub">这些条目还没评到这一档，右键或长按任意条目可打分</p>
          <button class="empty-cta" @click="scoreFilter = 0">
            <span>显示全部</span>
            <Icon id="arrow-right" :size="15" />
          </button>
        </div>
      </template>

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
              :score="ratings.scoreOf(item.key)"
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
