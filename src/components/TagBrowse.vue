<script setup>
import { computed, ref, watch } from "vue";
import { useNotification } from "naive-ui";
import { invoke } from "@tauri-apps/api/core";
import { useTags } from "../store/tags";
import { useSettings } from "../store/settings";
import { covers } from "../store/browserCache";
import { tagColor, hexToRgba } from "../utils/tagColor";
import { openSearchItem } from "../utils/open";
import { closeContextMenu, openContextMenu, openGenericMenu, requestConfirm } from "../utils/contextMenu";
import { buildItemMenu } from "../utils/itemMenu";
import { useItemActions } from "../utils/itemActions";
import { useCellLongPress } from "../utils/longPress";
import { useLazyCovers } from "../utils/lazyCovers";
import { createScrollRestorer } from "../utils/scrollAnchor";
import { entranceActive, markEntrancePlayed } from "../utils/entranceOnce";
import { byName, kindOfRow, nodeShape } from "../utils/libraryView";
import { TAG_KINDS, TAG_KIND_ORDER, kindLabel, inferTagKind } from "../utils/tagKind";
import Icon from "./Icon.vue";
import CoverCell from "./CoverCell.vue";

defineOptions({ name: "TagBrowse" });

const tagsStore = useTags();
const settings = useSettings();
const notification = useNotification();
const router = useRouter();
const { editTags } = useItemActions();

// 多选标签（AND 交集）：勾选多个标签，展示同时拥有全部选中标签的条目。
const selectedTags = ref([]); // TagRow[]（来自 tagsStore.allTags 的引用）
const items = ref([]);
const parents = ref([]);
const loading = ref(false);
const renamingId = ref(null);
const renameValue = ref("");
const filterText = ref(""); // 标签云即时筛选（客户端）
const previewTag = ref(null); // 未筛选时，展示“精选”最高频标签的条目
let lastPreviewAt = 0;

const entering = entranceActive("tags");

/* ===== 标签云派生 ===== */
const sortedTags = computed(() =>
  [...tagsStore.allTags].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"))
);
const q = computed(() => filterText.value.trim().toLowerCase());
const cloudTags = computed(() =>
  q.value
    ? sortedTags.value.filter((t) => t.name.toLowerCase().includes(q.value))
    : sortedTags.value
);
const isSelected = (tag) => selectedTags.value.some((t) => t.id === tag.id);

/* ===== 标签类型（kind）：入库优先，未设置时按标题启发式推测 ===== */
const inferredKind = ref({}); // tagId -> kind（仅展示建议，不落库）
const kindOf = (tag) => tag.kind || inferredKind.value[tag.id] || "";

// 一次拉取所有「未定类型」标签的条目名样本 → 前端推断
const ensureKindHints = async () => {
  const needId = tagsStore.allTags.filter((t) => !t.kind).map((t) => t.id);
  if (!needId.length) return;
  try {
    const samples = (await invoke("get_tag_samples", { tagIds: needId })) || [];
    const next = { ...inferredKind.value };
    for (const s of samples) {
      const tag = tagsStore.allTags.find((t) => t.id === s.tagId);
      if (tag && !tag.kind) next[s.tagId] = inferTagKind(tag.name, s.names || []);
    }
    inferredKind.value = next;
  } catch (error) {
    console.error("TAGS-KIND-HINTS-FAIL", error);
  }
};

const kindHead = (kind) => TAG_KINDS.find((k) => k.value === kind) || TAG_KINDS[TAG_KINDS.length - 1];

// 按 kind 分组（顺序：作者→系列→角色→题材→其它），供左侧面板分区展示
const kindGroups = computed(() => {
  const groups = TAG_KIND_ORDER.map((value) => ({
    value,
    label: kindHead(value).label,
    tags: [],
  }));
  for (const tag of cloudTags.value) {
    const g = groups.find((x) => x.value === kindOf(tag));
    if (g && !g.tags.includes(tag)) g.tags.push(tag);
  }
  return groups.filter((g) => g.tags.length);
});

/* ===== 分组折叠 ===== */
// 标签页初次进入时收起所有分组，用户点击分组标题后再展开。
const collapsedKinds = ref(new Set(TAG_KIND_ORDER));
const toggleKindGroup = (kind) => {
  const next = new Set(collapsedKinds.value);
  if (next.has(kind)) next.delete(kind);
  else next.add(kind);
  collapsedKinds.value = next;
};
// 筛选时始终展开，避免匹配被折叠组藏住
const isKindCollapsed = (kind) =>
  !q.value && collapsedKinds.value.has(kind);

// 计数 → 字号层级：重标签（≥5）更大，轻标签轻巧收起
const tierOf = (tag) => (tag.count >= 5 ? "lg" : tag.count >= 2 ? "md" : "sm");

// 每枚标签固定色（哈希推导），经 --c 供 CSS 的 color-mix 调制
const chipStyle = (tag, i) => ({
  "--c": tagColor(tag.name),
  animationDelay: entering ? `${Math.min(i * 32, 420)}ms` : undefined,
});
const tagChipStyle = (name) => {
  const c = tagColor(name);
  return { color: c, background: hexToRgba(c, 0.12), borderColor: hexToRgba(c, 0.4) };
};

/* ===== 多选筛选 ===== */
// 未筛选时，加载“精选”：条目最多的那个标签下的内容，填充浏览态
const loadPreview = async () => {
  const top = [...tagsStore.allTags].sort((a, b) => b.count - a.count)[0];
  if (!top) {
    items.value = [];
    parents.value = [];
    previewTag.value = null;
    return;
  }
  // 短时间内的同标签重访不重复拉取（避免反复切页时刷新闪烁）
  if (previewTag.value?.id === top.id && items.value.length && Date.now() - lastPreviewAt < 8000) {
    return;
  }
  loading.value = true;
  try {
    const res = await invoke("get_tag_items", { tagIds: [top.id], limit: 100 });
    previewTag.value = top;
    items.value = res.items || [];
    parents.value = res.parents || [];
    lastPreviewAt = Date.now();
  } catch (error) {
    console.error("TAGS-PREVIEW-FAIL", error);
    items.value = [];
    parents.value = [];
  } finally {
    loading.value = false;
    observeCovers();
  }
};

const refreshItems = async () => {
  if (!selectedTags.value.length) {
    previewTag.value = null; // 强制重拉精选，确保回到浏览态时数据干净
    await loadPreview();
    return;
  }
  loading.value = true;
  try {
    const res = await invoke("get_tag_items", {
      tagIds: selectedTags.value.map((t) => t.id),
      limit: 100,
    });
    items.value = res.items || [];
    parents.value = res.parents || [];
  } catch (error) {
    console.error("TAGS-GET-ITEMS-FAIL", error);
    items.value = [];
    parents.value = [];
  } finally {
    loading.value = false;
    observeCovers();
  }
};

const toggleTag = async (tag) => {
  const i = selectedTags.value.findIndex((t) => t.id === tag.id);
  if (i >= 0) selectedTags.value.splice(i, 1);
  else selectedTags.value.push(tag);
  await refreshItems();
};

const clearSelection = () => {
  selectedTags.value = [];
  refreshItems();
};

const resultsVisible = computed(() => selectedTags.value.length > 0 || !!previewTag.value);

/* ===== 结果分组（与搜索页同款三段式） ===== */
const tagComics = computed(() =>
  items.value
    .filter((r) => r.kind === "comic")
    .map((r) => ({
      name: r.name,
      key: r.pathKey,
      path: r.pathKey,
      pathKey: r.pathKey,
      ext: r.ext || "",
      kind: "comic",
      folder: r.folder,
      dir: r.parentPath || r.pathKey,
    }))
    .sort(byName)
);

const tagPacks = computed(() =>
  items.value
    .filter((r) => r.kind === "pack" || r.kind === "group")
    .map((r) => {
      const k = r.kind === "group" ? { kind: "group", ext: "group" } : kindOfRow(r);
      return nodeShape(r, r.folder || "", k.kind, k.ext);
    })
    .sort(byName)
);

const tagFileGroups = computed(() => {
  const groups = new Map();
  for (const f of items.value) {
    if (f.kind !== "video" && f.kind !== "image") continue;
    const parentKey = f.parentPath || "";
    if (!groups.has(parentKey)) {
      const parent = parents.value.find((p) => p.pathKey === parentKey);
      groups.set(parentKey, {
        parentPath: parentKey,
        parentName:
          parent?.name ||
          String(parentKey).split(/[\\/]/).filter(Boolean).pop() ||
          "未知目录",
        files: [],
      });
    }
    groups.get(parentKey).files.push(f);
  }
  const list = Array.from(groups.values());
  for (const g of list) g.files.sort(byName);
  return list.sort((a, b) =>
    a.parentName.localeCompare(b.parentName, "zh-Hans-CN", { numeric: true })
  );
});

/* ===== 标签重命名 / 删除 ===== */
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
                @click="longPress.onCellClick(() => openTagItem(item))"
              />
            </ul>

            <template v-for="(group, g) in tagFileGroups" :key="group.parentPath">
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
