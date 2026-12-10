<script setup>
import { useNotification } from "naive-ui";
import { useTags } from "../store/tags";
import { useSettings } from "../store/settings";
import { covers } from "../store/browserCache";
import { openSearchItem } from "../utils/open";
import { closeContextMenu, openContextMenu, openGenericMenu, requestConfirm } from "../utils/contextMenu";
import { buildItemMenu } from "../utils/itemMenu";
import { useItemActions } from "../utils/itemActions";
import { useCellLongPress } from "../utils/longPress";
import { useLazyCovers } from "../utils/lazyCovers";
import { createScrollRestorer } from "../utils/scrollAnchor";
import { entranceActive, markEntrancePlayed } from "../utils/entranceOnce";
import { TAG_KINDS, kindLabel } from "../utils/tagKind";
// 左栏标签云（utils/tagCloud）与结果区（utils/tagResults）各自独立；
// 本组件保留改名/删除/右键菜单、滚动恢复与打开条目。
import { useTagCloud } from "../utils/tagCloud";
import { PAGE_SIZE, useTagResults } from "../utils/tagResults";
import { readingProgressOf } from "../utils/progress";
import Icon from "./Icon.vue";
import CoverCell from "./CoverCell.vue";
import TagManagePanel from "./TagManagePanel.vue";

defineOptions({ name: "TagBrowse" });

const tagsStore = useTags();
const settings = useSettings();
const notification = useNotification();
const router = useRouter();
const { editTags } = useItemActions();

// 入场错峰只在首次进入播一次：取一次性快照传进标签云，后续重渲染不再补动画。
const entering = entranceActive("tags");

/* ===== 左栏标签云 ===== */
const cloud = useTagCloud({ tagsStore, entering });
const {
  selectedTags,
  filterText,
  cloudTags,
  kindGroups,
  kindOf,
  isSelected,
  ensureKindHints,
  toggleKindGroup,
  expandFirstContentGroup,
  expandKind,
  isKindCollapsed,
  tierOf,
  chipStyle,
  tagChipStyle,
  toggleSelection,
} = cloud;

/* ===== 结果区 ===== */
const results = useTagResults({
  selectedTags: () => selectedTags.value,
  allTags: () => tagsStore.allTags,
  observeCovers: () => observeCovers(),
});
const {
  items,
  total,
  loading,
  loadingMore,
  loadMoreFailed,
  previewTag,
  loadPreview,
  refreshItems,
  loadMore,
  hasMore,
  resultsVisible,
  tagComics,
  tagPacks,
  tagFileGroups,
} = results;

// 条目级标签保存后（标签页里右键条目移除/新增标签）立即重取结果区：
// 被移除当前标签的条目当场消失，命中数随之更新，不用手动切换标签。
// 清掉 previewTag 是为了绕过「8 秒内同标签不重复拉取」，浏览态也要真的重取。
watch(() => tagsStore.itemsVersion, () => {
  previewTag.value = null;
  refreshItems();
});

/* ===== 选择：状态在标签云，重载在结果区 ===== */
const toggleTag = async (tag) => {
  toggleSelection(tag);
  await refreshItems();
};

const clearSelection = () => {
  selectedTags.value = [];
  refreshItems();
};

// 选中项可能来自旧快照：计数取库内实时值，0 计数时才给删除入口。
const selectedLiveTag = computed(() => {
  if (selectedTags.value.length !== 1) return null;
  return tagsStore.allTags.find((t) => t.id === selectedTags.value[0].id) || null;
});

/* ===== 标签重命名 / 删除 ===== */
const renamingId = ref(null);
const renameValue = ref("");

const startRename = (tag) => {
  renamingId.value = tag.id;
  renameValue.value = tag.name;
};

const commitRename = async () => {
  if (renamingId.value == null) return;
  const name = renameValue.value.trim().replace(/\s+/g, " ");
  const id = renamingId.value;
  renamingId.value = null;
  if (!name) return;
  try {
    await tagsStore.renameTag(id, name);
    // 更新选中项显示名，并刷新结果里的 matchedTags 名称
    const sel = selectedTags.value.find((t) => t.id === id);
    if (sel) sel.name = name;
    if (selectedTags.value.length) await refreshItems();
  } catch (error) {
    console.error("TAGS-RENAME-FAIL", error);
    notification.error({
      title: "重命名失败",
      content: error?.message || "请检查标签名是否已被占用",
      duration: 2500,
    });
  }
};

const requestDeleteTag = (tag) => {
  requestConfirm({
    id: "delete-tag",
    label: "删除标签",
    message: `确认删除标签「${tag.name}」？所有条目上的该标签都会被移除。`,
    confirmLabel: "删除",
    onConfirm: async () => {
      try {
        await tagsStore.deleteTag(tag.id);
        const i = selectedTags.value.findIndex((t) => t.id === tag.id);
        if (i >= 0) selectedTags.value.splice(i, 1);
        closeContextMenu();
        await refreshItems();
      } catch (error) {
        console.error("TAGS-DELETE-FAIL", error);
        notification.error({ title: "删除失败", content: "请重试", duration: 2500 });
      }
    },
  });
};

/* ===== 改类型后的可见反馈：目标组展开 + 芯片短暂高亮 + 滚到可视区 ===== */
const flashId = ref(null);
let flashTimer = null;
const flashTag = (id) => {
  flashId.value = id;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    flashId.value = null;
    flashTimer = null;
  }, 1200);
};

const revealTag = (id, kind) => {
  // 筛选态所有组本就展开，只做高亮 + 滚动，不改用户潜在的折叠态。
  if (!filterText.value) expandKind(kind);
  nextTick(() => {
    const wrap = cloudRef.value?.querySelector(`.chip-wrap[data-id="${id}"]`);
    if (wrap?.scrollIntoView) {
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      wrap.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
    }
    flashTag(id);
  });
};

// 空态里的删除入口不在菜单内：先开一个空菜单承载确认面板，再走同一删除流程。
const requestDeleteFromEmpty = (tag, e) => {
  openContextMenu({ x: e.clientX, y: e.clientY, items: [], trigger: e.currentTarget });
  requestDeleteTag(tag);
};

/* ===== 管理标签面板：入口常显，面板内改名 / 改类型 / 删除 ===== */
// 管理入口从芯片里拿出来：芯片只留名称 / 计数 / 勾选，不再为 hover 按钮让位。
const manageOpen = ref(false);
const manageTriggerRef = ref(null);

const openManagePanel = () => {
  manageOpen.value = true;
};

const closeManagePanel = () => {
  manageOpen.value = false;
  nextTick(() => manageTriggerRef.value?.focus({ preventScroll: true }));
};

// 面板改名后同步选中项显示名与结果区的 matchedTags；删除由 requestDeleteTag 统一处理。
const onManageRenamed = async (id, name) => {
  const sel = selectedTags.value.find((t) => t.id === id);
  if (sel) sel.name = name;
  if (selectedTags.value.length) await refreshItems();
};

const onManageKind = (id, kind) => revealTag(id, kind);

const onManageDelete = (tag, event) => {
  // 复用全局删除确认：先开一个空菜单承载确认面板，位置取点击处。
  openContextMenu({ x: event.clientX, y: event.clientY, items: [], trigger: event.currentTarget });
  requestDeleteTag(tag);
};

/* ===== 右键 / 长按 ===== */
const openTagMenu = (tag, x, y, trigger = null) => {
  const inferred = kindOf(tag); // 入库值优先，空则启发式推测
  // 标记只认显式写入：未固化时把推测值标为「建议」，点击后写库变「当前」。
  const kindMark = (k) =>
    tag.kind && tag.kind === k.value
      ? "（当前）"
      : !tag.kind && inferred && inferred === k.value
        ? "（建议）"
        : "";
  const setKind = async (kind) => {
    // 只按入库值判重：点「建议」要真的写库，点已固化的同一类型才是无操作。
    if (tag.kind === kind) return;
    try {
      await tagsStore.setTagKind(tag.id, kind);
      revealTag(tag.id, kind);
    } catch (error) {
      console.error("TAGS-SET-KIND-FAIL", error);
    }
  };
  openContextMenu({
    x,
    y,
    trigger,
    items: [
      {
        id: "toggle",
        label: isSelected(tag) ? "取消选择" : "选择标签",
        icon: "check",
        onSelect: () => {
          closeContextMenu();
          toggleTag(tag);
        },
      },
      ...TAG_KINDS.map((k) => ({
        id: `kind-${k.value || "none"}`,
        label: `类型 · ${k.label}${kindMark(k)}`,
        icon: k.icon,
        onSelect: async () => {
          closeContextMenu();
          await setKind(k.value);
        },
      })),
      {
        id: "rename",
        label: "重命名",
        icon: "pencil",
        onSelect: () => {
          closeContextMenu();
          startRename(tag);
        },
      },
      {
        id: "delete",
        label: "删除标签",
        icon: "trash",
        danger: true,
        // 不先关菜单：requestConfirm 在菜单原位渲染确认面板（与 itemActions 删除同款流程）
        onSelect: () => requestDeleteTag(tag),
      },
    ],
  });
};

const itemMap = new Map();
const rebuildItemMap = () => {
  itemMap.clear();
  for (const i of items.value) itemMap.set(i.pathKey, i);
};
watch(items, rebuildItemMap, { immediate: true });

const openItemMenu = (item, x, y) => {
  // 标签结果页只保留「打开 / 编辑标签」：这里是按标签聚合的只读结果区，
  // 复制/定位/删除统一回各自主页面处理。
  openContextMenu({
    x,
    y,
    items: buildItemMenu({
      item,
      actions: { editTags },
      show: { copy: false, reveal: false, delete: false },
      open: { icon: "book-open", onOpen: () => openTagItem(item) },
    }),
  });
};

const onPageContextMenu = (e) => {
  e.preventDefault();
  e.stopPropagation();
  const cell = e.target?.closest?.(".tag-chip, .book-cell, .file-hit");
  if (!cell) {
    openGenericMenu(e.clientX, e.clientY);
    return;
  }
  if (cell.classList.contains("tag-chip")) {
    const id = Number(cell.dataset.id);
    const hit = tagsStore.allTags.find((t) => t.id === id);
    if (hit) openTagMenu(hit, e.clientX, e.clientY, cell);
    else openGenericMenu(e.clientX, e.clientY);
  } else {
    const hit = itemMap.get(cell.dataset.key);
    if (hit) openItemMenu(hit, e.clientX, e.clientY);
    else openGenericMenu(e.clientX, e.clientY);
  }
};

const longPress = useCellLongPress({
  selector: ".tag-chip, .book-cell, .file-hit",
  resolveHit: (cell) => {
    if (cell.classList.contains("tag-chip")) {
      const id = Number(cell.dataset.id);
      return tagsStore.allTags.find((t) => t.id === id) || null;
    }
    return itemMap.get(cell.dataset.key) || null;
  },
  onHit: (hit, x, y, cell) => {
    if (hit.id !== undefined && hit.name !== undefined && hit.count !== undefined) openTagMenu(hit, x, y, cell);
    else openItemMenu(hit, x, y);
  },
  onEmpty: (x, y) => openGenericMenu(x, y),
});

/* ===== 封面懒加载 ===== */
const lazyCovers = useLazyCovers({
  selector: ".tag-page .book-cover, .tag-page .media-cover",
});
const observeCovers = () => lazyCovers.observe();

// 标签页在桌面端由「标签索引」和「结果区」分别滚动，移动端则由整页滚动。
const pageRef = ref(null);
const cloudRef = ref(null);
const resultsRef = ref(null);
const tagScroll = createScrollRestorer([
  {
    element: () => pageRef.value,
    stateKey: "tags:page",
    anchorKey: "tags:page",
    anchorSelector: ".book-cell[data-key], .file-hit[data-key]",
  },
  { element: () => cloudRef.value, stateKey: "tags:cloud", anchor: false },
  {
    element: () => resultsRef.value,
    stateKey: "tags:results",
    anchorKey: "tags:results",
    anchorSelector: ".book-cell[data-key], .file-hit[data-key]",
  },
]);
const saveTagScroll = () => tagScroll.capture();

const openTagItem = (item) => {
  // 在路由切换前主动捕获一次，避免 keep-alive 隐藏过程中 scrollTop 被浏览器复位。
  tagScroll.checkpoint();
  return openSearchItem(item, { back: "tags" });
};

onMounted(async () => {
  await tagsStore.loadTags();
  // 先按已入库 kind 展开，推断返回后再校正一次；用户点过组头后两者都不再生效。
  expandFirstContentGroup();
  ensureKindHints().finally(() => expandFirstContentGroup());
  if (!selectedTags.value.length) await loadPreview();
  observeCovers();
  markEntrancePlayed("tags");
});

onActivated(async () => {
  tagScroll.suspend();
  await tagsStore.loadTags();
  expandFirstContentGroup();
  ensureKindHints().finally(() => expandFirstContentGroup());
  if (!selectedTags.value.length) await loadPreview();
  await tagScroll.restoreAfterRender();
  observeCovers();
});

onDeactivated(() => {
  closeContextMenu();
  // 面板 Teleport 到 body，页面被 keep-alive 隐藏时必须主动收起。
  manageOpen.value = false;
  // keep-alive 隐藏时浏览器可能已经把容器的 scrollTop 钳回 0，
  // 位置与锚点已在滚动事件中保存，此处不要再读取被重置后的值覆盖它。
  tagScroll.suspend();
  lazyCovers.reset();
});

onUnmounted(() => {
  lazyCovers.reset();
  if (flashTimer) clearTimeout(flashTimer);
});
</script>


<template>
  <div
    class="tag-page"
    ref="pageRef"
    @scroll.passive="saveTagScroll"
    @contextmenu="onPageContextMenu"
    @touchstart="longPress.onTouchStart"
    @touchmove="longPress.onTouchMove"
    @touchend="longPress.onTouchEnd"
    @touchcancel="longPress.onTouchCancel"
  >
    <!-- 结果区状态头：常显，布局固定在顶部，不随内容滚动 -->
    <div v-if="tagsStore.allTags.length" class="sel-bar" :class="{ 'is-browsing': !selectedTags.length }">
      <span class="sel-intro">
        <Icon :id="selectedTags.length ? 'layers' : 'sparkles'" :size="13" />
        <template v-if="selectedTags.length">
          <span class="mono">已选 {{ selectedTags.length }}</span>
          <span class="sel-mode mono">AND 交集</span>
        </template>
        <template v-else>
          <span class="mono">精选 · {{ previewTag?.name || '—' }}</span>
        </template>
      </span>
      <div v-if="selectedTags.length" class="sel-chips">
        <button
          v-for="t in selectedTags"
          :key="t.id"
          type="button"
          class="sel-mini"
          :style="tagChipStyle(t.name)"
          :aria-label="`取消选择标签 ${t.name}`"
          @click="toggleTag(t)"
        >
          <Icon id="check" :size="10" class="sel-mini-check" />
          {{ t.name }}
        </button>
      </div>
      <div class="sel-actions">
        <span
          class="sel-hit mono"
          role="status"
          aria-live="polite"
          :aria-label="`已显示 ${items.length}，共 ${total} 条`"
        >
          <template v-if="loading">…</template>
          <template v-else>
            <span class="sel-hit-full"><span class="sel-hit-mid">已显示 </span><span class="sel-hit-num">{{ items.length }}</span><span class="sel-hit-mid"> / 共 </span><span class="sel-hit-num">{{ total }}</span><span class="sel-hit-mid"> 条</span></span>
            <span class="sel-hit-narrow"><span class="sel-hit-num">{{ items.length }}</span><span class="sel-hit-mid">/</span><span class="sel-hit-num">{{ total }}</span></span>
          </template>
        </span>
        <button v-if="selectedTags.length" type="button" class="sel-clear" @click="clearSelection">
          <Icon id="x" :size="12" />
          清空
        </button>
      </div>
    </div>

    <!-- 两栏工作区：左侧标签索引（固定），右侧结果（独立滚动） -->
    <div class="tag-workspace">
      <aside class="tag-controls" aria-label="标签筛选">
        <!-- 标签索引 -->
        <section
          class="cloud"
          :class="{ 'has-filter': !!filterText }"
          title="点击标签可多选组合筛选"
        >
          <div v-if="tagsStore.allTags.length" class="cloud-head">
            <div class="cloud-head-row">
              <span class="cloud-title mono">标签索引</span>
              <span v-if="filterText" class="cloud-filter-count mono">{{ cloudTags.length }} 条</span>
              <button
                ref="manageTriggerRef"
                type="button"
                class="cloud-manage"
                aria-haspopup="dialog"
                aria-controls="tag-manage-panel"
                @click="openManagePanel"
              >
                <Icon id="tag" :size="13" />
                <span>管理标签</span>
              </button>
            </div>
            <div class="cloud-filter">
              <Icon id="filter" :size="13" class="cloud-filter-ico" />
              <input
                v-model="filterText"
                class="cloud-filter-input mono"
                placeholder="筛选标签"
                aria-label="筛选标签"
                spellcheck="false"
                @keydown.esc="filterText = ''"
              />
              <button
                v-if="filterText"
                type="button"
                class="cloud-filter-clear"
                title="清空"
                aria-label="清空标签筛选"
                @click="filterText = ''"
              >
                <Icon id="x" :size="11" />
              </button>
            </div>
          </div>

          <div v-if="cloudTags.length" ref="cloudRef" class="cloud-grid" @scroll.passive="saveTagScroll">
            <section v-for="g in kindGroups" :key="g.value" class="kind-group">
              <button
                type="button"
                class="kind-head"
                :aria-expanded="!isKindCollapsed(g.value)"
                @click="toggleKindGroup(g.value)"
              >
                <Icon id="chevron-right" :size="13" class="kind-chev" />
                <span class="kind-label mono">{{ g.label }}</span>
                <span class="kind-count mono">{{ g.tags.length }}</span>
                <span class="kind-rule"></span>
              </button>
              <div class="kind-chips" :class="{ collapsed: isKindCollapsed(g.value) }">
                <div
                  v-for="(tag, i) in g.tags"
                  :key="tag.id"
                  class="chip-wrap"
                  :data-id="tag.id"
                >
                  <button
                    type="button"
                    class="tag-chip"
                    :class="[
                      `t-${tierOf(tag)}`,
                      {
                        selected: isSelected(tag),
                        'chip-in': entering,
                        'chip-flash': flashId === tag.id,
                      },
                    ]"
                    :style="chipStyle(tag, i)"
                    :data-id="tag.id"
                    :aria-pressed="isSelected(tag)"
                    :title="`${kindLabel(kindOf(tag))} · ${tag.count} 条目`"
                    @click="toggleTag(tag)"
                  >
                    <template v-if="renamingId === tag.id">
                      <input
                        v-model="renameValue"
                        class="tag-rename-input"
                        autofocus
                        aria-label="重命名标签"
                        spellcheck="false"
                        @click.stop
                        @focus="$event.target.select()"
                        @keydown.enter="commitRename"
                        @keydown.esc="renamingId = null"
                        @blur="commitRename"
                      />
                    </template>
                    <template v-else>
                      <span class="chip-hole"></span>
                      <span class="chip-name">{{ tag.name }}</span>
                      <span class="chip-count mono">{{ tag.count }}</span>
                      <span v-if="isSelected(tag)" class="chip-check">
                        <Icon id="check" :size="10" :stroke-width="3" />
                      </span>
                    </template>
                  </button>
                </div>
              </div>
            </section>
          </div>

          <div v-else-if="tagsStore.allTags.length" class="cloud-empty">
            <Icon id="search" :size="16" />
            <span class="mono">没有匹配的标签 · {{ q }}</span>
            <button class="cloud-empty-reset" @click="filterText = ''">
              <Icon id="x" :size="11" /> 清除筛选
            </button>
          </div>

          <div v-else class="first-empty">
            <div class="first-empty-glyph" aria-hidden="true">签</div>
            <p class="first-empty-title">还没有任何标签</p>
            <p class="first-empty-sub">
              在书架或搜索页对任意条目右键 / 长按，选择「编辑标签」，即可开始建立你的索引。
            </p>
            <button class="first-empty-btn" @click="router.push('/')">
              <Icon id="book-open" :size="14" />
              去书架看看
            </button>
          </div>
        </section>
      </aside>

      <main ref="resultsRef" class="tag-results" @scroll.passive="saveTagScroll">
        <!-- 条目结果（浏览态=精选 · 筛选态=交集） -->
        <template v-if="resultsVisible">
          <div v-if="loading" class="grid-loading">
            <div v-for="i in 8" :key="i" class="cover-skeleton"></div>
          </div>

          <template v-else-if="items.length">
            <ul class="book-grid">
              <CoverCell
                v-for="book in tagComics"
                :key="book.key"
                :item="book"
                :src="covers[book.key]"
                :folder="book.folder"
                :meta="settings.showSource"
                :progress="readingProgressOf(book)"
                @click="longPress.onCellClick(() => openTagItem(book))"
              />
            </ul>

            <div v-if="tagPacks.length" class="sec-head">
              <span class="sec-tick"></span>
              <span class="sec-title mono">目录</span>
              <span class="sec-count mono">{{ tagPacks.length }}</span>
              <span class="sec-rule"></span>
            </div>
            <ul class="book-grid">
              <CoverCell
                v-for="(item, i) in tagPacks"
                :key="item.key"
                :item="item"
                :src="covers[item.key]"
                :folder="item.folder"
                :meta="settings.showSource"
                :index="i"
                :progress="readingProgressOf(item)"
                @click="longPress.onCellClick(() => openTagItem(item))"
              />
            </ul>

            <template v-for="group in tagFileGroups" :key="group.parentPath">
              <div class="sec-head">
                <span class="sec-tick"></span>
                <span class="sec-title mono">文件 · 在「{{ group.parentName }}」中</span>
                <span class="sec-count mono">{{ group.files.length }}</span>
                <span class="sec-rule"></span>
              </div>
              <ul class="file-hit-list">
                <li
                  v-for="f in group.files"
                  :key="f.pathKey"
                  class="file-hit"
                  :data-key="f.pathKey"
                  @click="longPress.onCellClick(() => openTagItem(f))"
                >
                  <span class="file-hit-ico">
                    <Icon :id="f.kind === 'video' ? 'film' : 'image'" :size="16" />
                  </span>
                  <span class="file-hit-name">{{ f.name }}</span>
                  <span v-if="settings.showSource" class="file-hit-ext mono">{{ (f.ext || '').toUpperCase() }}</span>
                  <Icon id="chevron-right" :size="14" class="file-hit-arrow" />
                </li>
              </ul>
            </template>

            <div v-if="hasMore" class="load-more">
              <button type="button" class="load-more-btn" :disabled="loadingMore" @click="loadMore">
                {{
                  loadingMore
                    ? "加载中…"
                    : loadMoreFailed
                      ? "加载失败，点此重试"
                      : `加载更多（还有 ${total - items.length} 条）`
                }}
              </button>
            </div>
            <div v-else-if="total > PAGE_SIZE" class="load-more-end mono">
              已全部显示 · 共 {{ total }} 条
            </div>
          </template>

          <div v-else-if="selectedTags.length" class="empty-state">
            <Icon id="tag" :size="34" />
            <template v-if="selectedTags.length === 1">
              <p class="empty-title">「{{ selectedTags[0].name }}」下还没有条目</p>
              <p class="empty-sub">
                在书架 / 搜索页给条目加上「{{ selectedTags[0].name }}」，或换个标签看看
              </p>
            </template>
            <template v-else>
              <p class="empty-title">没有同时拥有这 {{ selectedTags.length }} 个标签的条目</p>
              <p class="empty-sub">减少选择的标签，或在书架 / 搜索页为条目补上「编辑标签」</p>
            </template>
            <template v-if="selectedLiveTag && selectedLiveTag.count === 0">
              <p class="empty-zero">这个标签还没有被任何条目使用</p>
              <button
                type="button"
                class="empty-delete"
                @click="requestDeleteFromEmpty(selectedLiveTag, $event)"
              >
                <Icon id="trash" :size="13" />
                删除「{{ selectedLiveTag.name }}」
              </button>
            </template>
          </div>
        </template>
      </main>
    </div>

    <TagManagePanel
      v-if="manageOpen"
      :kind-of="kindOf"
      @close="closeManagePanel"
      @renamed="onManageRenamed"
      @kind-set="onManageKind"
      @delete-tag="onManageDelete"
    />
  </div>
</template>

<style scoped src="./TagBrowse.css"></style>
