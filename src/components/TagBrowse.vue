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
import { useTagResults } from "../utils/tagResults";
import { readingProgressOf } from "../utils/progress";
import Icon from "./Icon.vue";
import CoverCell from "./CoverCell.vue";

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
const { items, loading, previewTag, loadPreview, refreshItems, resultsVisible, tagComics, tagPacks, tagFileGroups } =
  results;

/* ===== 选择：状态在标签云，重载在结果区 ===== */
const toggleTag = async (tag) => {
  toggleSelection(tag);
  await refreshItems();
};

const clearSelection = () => {
  selectedTags.value = [];
  refreshItems();
};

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
        await refreshItems();
      } catch (error) {
        console.error("TAGS-DELETE-FAIL", error);
        notification.error({ title: "删除失败", content: "请重试", duration: 2500 });
      }
    },
  });
};

/* ===== 右键 / 长按 ===== */
const openTagMenu = (tag, x, y) => {
  const currentKind = kindOf(tag);
  const setKind = async (kind) => {
    if (kind === currentKind || kind === kindOf(tag)) return; // 已为此类型，无需写库
    try {
      await tagsStore.setTagKind(tag.id, kind);
    } catch (error) {
      console.error("TAGS-SET-KIND-FAIL", error);
    }
  };
  openContextMenu({
    x,
    y,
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
        label: `类型 · ${k.label}${currentKind === k.value ? "（当前）" : ""}`,
        icon: k.icon,
        onSelect: async () => {
          closeContextMenu();
          await setKind(k.value);
          tagsStore.loadTags();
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
    if (hit) openTagMenu(hit, e.clientX, e.clientY);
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
  onHit: (hit, x, y) => {
    if (hit.id !== undefined && hit.name !== undefined && hit.count !== undefined) openTagMenu(hit, x, y);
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
  ensureKindHints();
  if (!selectedTags.value.length) await loadPreview();
  observeCovers();
  markEntrancePlayed("tags");
});

onActivated(async () => {
  tagScroll.suspend();
  await tagsStore.loadTags();
  ensureKindHints();
  if (!selectedTags.value.length) await loadPreview();
  await tagScroll.restoreAfterRender();
  observeCovers();
});

onDeactivated(() => {
  closeContextMenu();
  // keep-alive 隐藏时浏览器可能已经把容器的 scrollTop 钳回 0，
  // 位置与锚点已在滚动事件中保存，此处不要再读取被重置后的值覆盖它。
  tagScroll.suspend();
  lazyCovers.reset();
});

onUnmounted(() => {
  lazyCovers.reset();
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
        <span class="sel-hit mono">
          {{ loading ? "…" : selectedTags.length ? `命中 ${items.length} 条` : `${items.length} 条` }}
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
            <span class="cloud-title mono">标签索引</span>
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
            <span v-if="filterText" class="cloud-filter-count mono">{{ cloudTags.length }} 条</span>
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
                <button
                  v-for="(tag, i) in g.tags"
                  :key="tag.id"
                  type="button"
                  class="tag-chip"
                  :class="[`t-${tierOf(tag)}`, { selected: isSelected(tag), 'chip-in': entering }]"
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
          </template>

          <div v-else-if="selectedTags.length" class="empty-state">
            <Icon id="tag" :size="34" />
            <p class="empty-title">没有同时拥有这些标签的条目</p>
            <p class="empty-sub">减少选择的标签，或在书架 / 搜索页为条目补上「编辑标签」</p>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped src="./TagBrowse.css"></style>
