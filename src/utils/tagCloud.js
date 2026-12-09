// 标签索引（左栏标签云）的状态与派生：排序、即时筛选、按类型分组与折叠、
// 每枚标签的固定色与入场错峰，以及未定类型标签的启发式推测。
//
// 从 TagBrowse.vue 抽出：这一层只依赖 tagsStore.allTags，和「结果区怎么加载」无关。
// 混在一起时，标签云的排序/折叠调整要在结果加载与菜单代码里翻找。
import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { hexToRgba, tagColor } from "./tagColor";
import { TAG_KINDS, TAG_KIND_ORDER, inferTagKind } from "./tagKind";

// 折叠态属于「本会话」而不是某一次页面挂载：标签页不是 keep-alive 子页，
// 切走再回来会重建 composable，用户点过的组不能被默认展开策略重新打开。
const sessionCollapsed = new Set(TAG_KIND_ORDER);
let groupsTouched = false;
let autoExpandedKind = null;

/**
 * @param tagsStore useTags()
 * @param entering  进入时是否播入场错峰动画（一次性快照，与页面挂载时机对齐）
 */
export const useTagCloud = ({ tagsStore, entering }) => {
  // 多选标签（AND 交集）：勾选多个标签，展示同时拥有全部选中标签的条目。
  const selectedTags = ref([]); // TagRow[]（来自 tagsStore.allTags 的引用）
  const filterText = ref(""); // 标签云即时筛选（客户端）
  // tagId -> kind（启发式推测，仅展示建议，不落库）
  const inferredKind = ref({});
  // 标签页初次进入时收起所有分组，首次加载后自动展开第一个有内容的组；
  // 一旦用户点过组头，本会话不再自动改展开态（切页返回也保持）。
  const collapsedKinds = ref(new Set(sessionCollapsed));
  const applyCollapsed = (next) => {
    collapsedKinds.value = next;
    sessionCollapsed.clear();
    for (const kind of next) sessionCollapsed.add(kind);
  };

  const sortedTags = computed(() =>
    [...tagsStore.allTags].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"))
  );
  const q = computed(() => filterText.value.trim().toLowerCase());
  const cloudTags = computed(() =>
    q.value ? sortedTags.value.filter((t) => t.name.toLowerCase().includes(q.value)) : sortedTags.value
  );
  const isSelected = (tag) => selectedTags.value.some((t) => t.id === tag.id);

  // ===== 标签类型（kind）：入库优先，未设置时按标题启发式推测 =====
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

  const toggleKindGroup = (kind) => {
    groupsTouched = true;
    autoExpandedKind = null;
    const next = new Set(collapsedKinds.value);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    applyCollapsed(next);
  };

  // 首次进入只展开 TAG_KIND_ORDER 中第一个有内容的组；用户操作过就不再自动改。
  // 会被调用两次：按已入库 kind 一次、启发式推断完成后再校正一次。
  const expandFirstContentGroup = () => {
    if (groupsTouched) return;
    const first = kindGroups.value[0];
    if (!first) return;
    const next = new Set(collapsedKinds.value);
    if (autoExpandedKind && autoExpandedKind !== first.value) next.add(autoExpandedKind);
    next.delete(first.value);
    applyCollapsed(next);
    autoExpandedKind = first.value;
  };

  // 改类型后目标组必须可见：不受「用户已手动折叠」守卫影响。
  const expandKind = (kind) => {
    if (!collapsedKinds.value.has(kind)) return;
    const next = new Set(collapsedKinds.value);
    next.delete(kind);
    applyCollapsed(next);
  };

  // 筛选时始终展开，避免匹配被折叠组藏住
  const isKindCollapsed = (kind) => !q.value && collapsedKinds.value.has(kind);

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

  // 选择/取消是纯状态变更：数据重载由调用方（结果区）决定何时触发。
  const toggleSelection = (tag) => {
    const i = selectedTags.value.findIndex((t) => t.id === tag.id);
    if (i >= 0) selectedTags.value.splice(i, 1);
    else selectedTags.value.push(tag);
  };

  return {
    selectedTags,
    filterText,
    q,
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
  };
};
