<script setup>
import { nextTick } from "vue";
import { useBooks } from "../store/loadBooks";
import { useUI } from "../store/ui";
import { useSettings } from "../store/settings";
import { Window } from "@tauri-apps/api/window";
import Icon from "./Icon.vue";
import { openSearchItem } from "../utils/open";

const appWindow = new Window("main");

const booksStore = useBooks();
const ui = useUI();
const settings = useSettings();
const router = useRouter();
const route = useRoute();
const isWindows = computed(() => booksStore.platform === "windows");
const searchInput = ref(null);
const searchExpanded = ref(false);
let searchTimer = null;

// 三个独立断点：<640 手机、短横屏（高≤480 横放）、以及 640–899 窄屏。
// 宽高都靠 CSS 决定栏高，这里只负责决定搜索的形态，避免 JS/CSS 两套判定。
const phoneQuery = window.matchMedia("(max-width: 639px)");
const shortLandscapeQuery = window.matchMedia("(max-height: 480px) and (orientation: landscape)");
const touchQuery = window.matchMedia("(pointer: coarse)");
const isPhone = ref(phoneQuery.matches);
const isShortLandscape = ref(shortLandscapeQuery.matches);
const isTouch = ref(touchQuery.matches || (navigator.maxTouchPoints || 0) > 0);
const compactHeader = computed(() => isPhone.value || isShortLandscape.value);

const pageTitle = computed(() => {
  // 开发夹具：`#/?longtitle=1` 用超长标题验证省略规则（生产构建不生效）。
  if (import.meta.env.DEV && route.query.longtitle) {
    return "这是一条用于验收超长标题省略行为的页面标题：全局顶栏重做与窄屏适配说明";
  }
  return route.meta?.title || "朝闻道";
});
const pageEyebrow = computed(() => route.meta?.nav?.index || "");

// 搜索是全局能力，但不应该在每个页面都占据完整输入框。
// 手机 / 短横屏一律先收成图标；桌面只在主界面和搜索页常驻输入框，设置页无入口。
const searchMode = computed(() => {
  if (route.path === "/settings") return "none";
  if (compactHeader.value) return "icon";
  if (route.path === "/" || route.path === "/search") return "full";
  if (["/shelf", "/browse", "/tags", "/recent"].includes(route.path)) return "icon";
  return "none";
});

// 图标态点开后的整行输入；整行态（桌面主界面/搜索页）始终展开。
const rowExpanded = computed(() => searchMode.value === "icon" && searchExpanded.value);
const showSearchInput = computed(() => searchMode.value === "full" || rowExpanded.value);
// 搜索页本身就是结果页：关键词同步到顶栏后不能再弹一层重复结果。
const searchResultsVisible = computed(
  () => route.path !== "/search" && ui.searchOpen && !!ui.searchQuery.trim()
);

// 「最近」范围跟当前主界面视图；其它页面一律全部。
const recentScope = computed(() => {
  if (route.name !== "Home") return "all";
  return ui.homeMode === "comics" || ui.homeMode === "media" ? ui.homeMode : "all";
});

const openRecent = () => {
  if (route.path === "/recent") return;
  const scope = recentScope.value;
  router.push({ path: "/recent", query: scope === "all" ? {} : { scope } });
};

const topItems = computed(() => ui.searchItems.slice(0, 8));

const itemIcon = (item) => {
  if (item.kind === "comic") return "book-open";
  if (item.kind === "video") return "film";
  if (item.kind === "image") return "image";
  if (item.kind === "group") return "folder";
  return item.mediaType === "video" ? "film" : item.mediaType === "image" ? "image" : "folder";
};

const itemMeta = (item) => {
  if (!settings.showSource) return "";
  let meta;
  if (item.kind === "comic") meta = (item.ext || "comic").toUpperCase();
  else if (item.kind === "video" || item.kind === "image") {
    const parent = ui.searchParents.find((p) => p.pathKey === item.parentPath);
    meta = parent ? parent.name : "文件";
  } else if (item.kind === "group") meta = "目录";
  else meta = item.mediaType === "video" ? "视频" : item.mediaType === "image" ? "图片" : "媒体";
  // 标签命中的条目在元信息前加 #标签 标记
  const tag = item.matchedTags?.[0];
  return tag ? `#${tag} · ${meta}` : meta;
};

// 搜索展开态只有「输入框 + 取消」：取消是触屏唯一的退出入口，命中区固定 44×44。
const cancelSearch = () => {
  ui.searchQuery = "";
  ui.searchOpen = false;
  searchExpanded.value = false;
  searchInput.value?.blur();
};

const clearSearch = () => {
  ui.searchQuery = "";
  ui.searchOpen = false;
  searchInput.value?.focus();
};

const openSearch = async () => {
  if (searchMode.value === "none") return;
  if (searchMode.value === "icon") searchExpanded.value = true;
  await nextTick();
  searchInput.value?.focus();
};

const pickItem = (item) => {
  ui.searchOpen = false;
  // 记录来源页：让查看器/阅读器的「返回」回到当前页面（搜索下拉可出现在任何顶层页上）
  const from = { "/": "home", "/shelf": "shelf", "/browse": "browse", "/tags": "tags", "/search": "search" }[route.path];
  // /search 页内直接点结果：回退需带上当前关键词，让搜索页恢复原结果与位置
  openSearchItem(item, from === "search" ? { back: "search", q: ui.searchQuery } : from ? { back: from } : {});
};

const showAllResults = () => {
  const q = ui.searchQuery.trim();
  if (!q) return;
  ui.searchOpen = false;
  if (route.path === "/search") {
    router.replace({ path: "/search", query: { q } });
  } else {
    router.push({ path: "/search", query: { q } });
  }
};

// 输入防抖 250ms 后走 SQL 搜索；清空时同步清掉结果。
watch(
  () => ui.searchQuery,
  () => {
    clearTimeout(searchTimer);
    if (!ui.searchQuery.trim()) {
      ui.searchItems = [];
      ui.searchParents = [];
      ui.searching = false;
      ui.searchOpen = false;
      return;
    }
    ui.searchOpen = true;
    searchTimer = setTimeout(() => ui.runSearch(), 250);
  }
);

// "/" 聚焦搜索框，Esc 关闭搜索状态。
const onGlobalKeydown = (e) => {
  const tag = e.target?.tagName;
  if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA" && !e.target?.isContentEditable) {
    e.preventDefault();
    openSearch();
  } else if (e.key === "Escape" && document.activeElement === searchInput.value) {
    cancelSearch();
  } else if (e.key === "Escape" && rowExpanded.value) {
    cancelSearch();
  }
};

const onDocClick = (e) => {
  if (!e.target?.closest?.(".tb-search-wrap, .tb-search-btn, .search-results")) {
    ui.searchOpen = false;
    if (searchMode.value === "icon") searchExpanded.value = false;
  }
};

// 标题区即窗口拖动区（已移除原来的整条 tb-drag，它曾吃掉顶栏中间的点击）。
const onTitleMouseDown = (e) => {
  if (!isWindows.value || e.button !== 0) return;
  if (e.target.closest("button, input")) return;
  appWindow.startDragging();
};

const syncMedia = () => {
  isPhone.value = phoneQuery.matches;
  isShortLandscape.value = shortLandscapeQuery.matches;
  isTouch.value = touchQuery.matches || (navigator.maxTouchPoints || 0) > 0;
};

watch(
  () => route.path,
  () => {
    ui.searchOpen = false;
    searchExpanded.value = false;
  }
);

onMounted(() => {
  window.addEventListener("keydown", onGlobalKeydown);
  document.addEventListener("click", onDocClick);
  phoneQuery.addEventListener("change", syncMedia);
  shortLandscapeQuery.addEventListener("change", syncMedia);
  touchQuery.addEventListener("change", syncMedia);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onGlobalKeydown);
  document.removeEventListener("click", onDocClick);
  phoneQuery.removeEventListener("change", syncMedia);
  shortLandscapeQuery.removeEventListener("change", syncMedia);
  touchQuery.removeEventListener("change", syncMedia);
  clearTimeout(searchTimer);
});
</script>

<template>
  <header class="topbar" :class="{ searching: rowExpanded }" data-tauri-drag-region>
    <div class="tb-title" @mousedown="onTitleMouseDown">
      <span v-if="pageEyebrow" class="tb-eyebrow mono">{{ pageEyebrow }}</span>
      <span v-if="pageEyebrow" class="tb-sep" aria-hidden="true"></span>
      <span class="tb-name" :title="pageTitle">{{ pageTitle }}</span>
    </div>

    <div class="tb-actions">
      <div v-if="showSearchInput" class="tb-search-wrap">
        <div class="tb-search">
          <Icon id="search" :size="16" class="tb-search-ico" />
          <input
            ref="searchInput"
            v-model="ui.searchQuery"
            class="tb-search-input"
            placeholder="搜索书架与文件"
            spellcheck="false"
            @focus="ui.searchOpen = true"
            @keydown.enter="showAllResults"
          />
          <button v-if="ui.searchQuery" class="tb-search-clear" title="清空" @click="clearSearch">
            <Icon id="x" :size="13" />
          </button>
          <span v-else class="tb-search-key mono">/</span>
        </div>
      </div>
      <button
        v-else-if="searchMode === 'icon'"
        class="tb-btn tb-search-btn"
        title="搜索"
        aria-label="搜索"
        @click="openSearch"
      >
        <Icon id="search" :size="19" />
      </button>

      <button v-if="rowExpanded" class="tb-cancel" title="取消搜索" @click="cancelSearch">取消</button>

      <button
        v-if="!rowExpanded"
        class="tb-btn tb-recent"
        :class="{ 'is-active': route.path === '/recent' }"
        title="最近"
        aria-label="最近"
        @click="openRecent"
      >
        <Icon id="history" :size="19" />
      </button>

      <div v-if="isWindows" class="tb-win">
        <span class="tb-win-sep" aria-hidden="true"></span>
        <button class="tb-btn tb-win-btn" title="最小化" @click="appWindow.minimize()">
          <Icon id="minus" :size="16" />
        </button>
        <button class="tb-btn tb-win-btn tb-close" title="关闭" @click="appWindow.close()">
          <Icon id="x" :size="16" />
        </button>
      </div>
    </div>
  </header>

  <!-- 结果层与内容区同级：它天然止于底栏上沿，不铺到窗口底，也不会被底栏盖住。 -->
  <div v-if="searchResultsVisible" class="search-results">
    <div class="search-results-inner">
      <p class="sr-hint mono">
        {{
          isTouch
            ? "输入即搜；点结果打开，点「取消」关闭"
            : "输入即搜 · Esc 关闭 · Enter 查看全部"
        }}
      </p>
      <div v-if="ui.searching" class="sr-empty">搜索中…</div>
      <template v-else-if="topItems.length">
        <div class="sr-list">
          <button
            v-for="item in topItems"
            :key="item.pathKey"
            class="search-drop-item"
            @click="pickItem(item)"
          >
            <span class="sdi-ico"><Icon :id="itemIcon(item)" :size="15" /></span>
            <span class="sdi-name">{{ item.name }}</span>
            <span class="sdi-meta mono">{{ itemMeta(item) }}</span>
          </button>
        </div>
        <button class="search-drop-all" @click="showAllResults">
          <span>查看全部 {{ ui.searchItems.length }} 条结果</span>
          <Icon id="chevron-right" :size="14" />
        </button>
      </template>
      <div v-else class="sr-empty">无匹配结果</div>
    </div>
  </div>
</template>

<style scoped lang="scss">
/* 贴边、入流、不悬浮：栏高只随断点变化，安全区叠加在栏内。 */
.topbar {
  position: relative;
  z-index: 30;
  flex: 0 0 auto;
  height: calc(56px + var(--safe-top, 0px));
  padding: var(--safe-top, 0px) max(24px, var(--safe-right, 0px)) 0 max(24px, var(--safe-left, 0px));
  display: flex;
  align-items: center;
  gap: 8px;
  background: color-mix(in srgb, var(--bg-1) 82%, transparent);
  backdrop-filter: blur(16px) saturate(1.3);
  border-bottom: 1px solid var(--line);
}

.tb-title {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  height: 100%;
}

.tb-eyebrow {
  flex: 0 0 auto;
  font-size: 10px;
  letter-spacing: 0.22em;
  color: var(--text-3);
}

.tb-sep {
  flex: 0 0 auto;
  width: 1px;
  height: 20px;
  background: var(--line-strong);
  margin: 0 2px;
}

.tb-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 16px;
  font-weight: 600;
  color: var(--text-1);
}

.tb-actions {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

/* 搜索展开时只有输入框可收缩：标题让位，动作与窗控不参与收缩。 */
.topbar.searching .tb-title {
  display: none;
}

.topbar.searching .tb-actions {
  flex: 1 1 auto;
  min-width: 0;
}

.tb-search-wrap {
  position: relative;
  width: min(320px, 26vw);
  flex: 0 1 auto;
  min-width: 0;
}

.topbar.searching .tb-search-wrap {
  flex: 1 1 0;
  width: auto;
}

.tb-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 38px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-1) 70%, transparent);
  transition: border-color 0.18s, box-shadow 0.18s;

  &:focus-within {
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
}

.tb-search-ico {
  color: var(--text-3);
  flex-shrink: 0;
}

.tb-search-input {
  flex: 1 1 0;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font-size: 13.5px;
  font-family: inherit;

  &::placeholder {
    color: var(--text-3);
  }
}

.tb-search-key {
  font-size: 11px;
  color: var(--text-3);
  padding: 1px 7px;
  border: 1px solid var(--line);
  border-radius: 6px;
}

.tb-search-clear {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  transition: background 0.2s, color 0.2s;

  &:hover {
    background: color-mix(in srgb, var(--text-1) 10%, transparent);
    color: var(--text-1);
  }
}

.tb-btn {
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  border: none;
  background: transparent;
  color: var(--text-2);
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.18s, color 0.18s;

  &:hover {
    background: color-mix(in srgb, var(--text-1) 8%, transparent);
    color: var(--text-1);
  }
}

.tb-recent.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}

.tb-close:hover {
  background: rgba(229, 72, 77, 0.14);
  color: #ff5c4d;
}

.tb-cancel {
  flex: 0 0 44px;
  width: 44px;
  min-width: 44px;
  height: 44px;
  min-height: 44px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.18s, color 0.18s;

  &:hover {
    background: color-mix(in srgb, var(--text-1) 8%, transparent);
    color: var(--text-1);
  }
}

/* 窗控是固定组：不参与收缩，窄窗里优先挤压输入框。 */
.tb-win {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 4px;
}

.tb-win-sep {
  width: 1px;
  height: 20px;
  background: var(--line);
  margin: 0 4px;
}

.tb-win .tb-btn {
  width: 34px;
  height: 34px;
}

/* ===== 结果层 ===== */
.search-results {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
  background: var(--bg-0);
}

.search-results-inner {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  padding: 12px clamp(22px, 4vw, 56px) 14px;
}

.sr-hint {
  flex: 0 0 auto;
  margin: 0 0 8px;
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--text-3);
}

.sr-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sr-empty {
  flex: 1;
  display: grid;
  place-items: center;
  font-size: 12.5px;
  color: var(--text-3);
}

.search-drop-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 42px;
  padding: 0 12px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  text-align: left;
  transition: background 0.2s, color 0.2s;

  &:hover {
    background: var(--accent-soft);
    color: var(--accent);
  }
}

.sdi-ico {
  display: grid;
  place-items: center;
  color: var(--text-3);
  flex-shrink: 0;
}

.sdi-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sdi-meta {
  font-size: 10px;
  color: var(--text-3);
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-drop-all {
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-top: 8px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent-soft) 35%, transparent);
  color: var(--accent);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 0.2s;

  &:hover {
    border-color: var(--accent);
  }
}

/* ===== 断点 ===== */
@media (max-width: 899px) {
  .topbar {
    padding: var(--safe-top, 0px) max(16px, var(--safe-right, 0px)) 0 max(16px, var(--safe-left, 0px));
    gap: 8px;
  }

  .tb-search-wrap {
    width: min(260px, 34vw);
  }
}

@media (max-width: 639px) {
  .topbar {
    height: calc(52px + var(--safe-top, 0px));
    padding: var(--safe-top, 0px) max(12px, var(--safe-right, 0px)) 0 max(12px, var(--safe-left, 0px));
    gap: 4px;
  }

  .tb-eyebrow,
  .tb-sep {
    display: none;
  }

  .tb-name {
    font-size: 15.5px;
  }

  .tb-actions {
    gap: 6px;
  }

  .tb-btn {
    width: 44px;
    height: 44px;
  }

  .tb-search {
    height: 44px;
  }

  .search-results-inner {
    padding: 10px 12px 14px;
  }

  /* 触屏没有键盘，隐藏 "/" 快捷键徽标 */
  .tb-search-key {
    display: none;
  }
}

/* 触屏平板（640–899）：动作也放大到 44，窗控保持 34。 */
@media (hover: none) and (max-width: 899px) {
  .tb-btn {
    width: 44px;
    height: 44px;
  }

  .tb-search {
    height: 44px;
  }
}

/* 短横屏：顶栏 48，只留图标；点开后再铺满整行。 */
@media (max-height: 480px) and (orientation: landscape) {
  .topbar {
    height: calc(48px + var(--safe-top, 0px));
  }

  .tb-btn {
    width: 44px;
    height: 44px;
  }

  .tb-search {
    height: 44px;
  }

  .tb-eyebrow,
  .tb-sep {
    display: none;
  }
}
</style>
