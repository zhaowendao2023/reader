// 标签结果区：选中标签的交集加载（未选中时加载「精选」），以及结果按
// 漫画 / 目录 / 单文件三段分组的视图模型。
//
// 从 TagBrowse.vue 抽出：加载语义（AND 交集、精选回落、短时间内重访不重复拉取）
// 与左栏标签云无关，和折叠/改名/菜单同处一个文件时容易改坏一处漏另一处。
import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { byName, kindOfRow, nodeShape } from "./libraryView";

const PREVIEW_REUSE_MS = 8000;
const RESULT_LIMIT = 100;

/**
 * @param selectedTags getter，当前选中的标签（空数组表示浏览态）
 * @param allTags      getter，全量标签（精选取条目最多的那个）
 * @param observeCovers 结果列表变化后重启封面懒加载
 */
export const useTagResults = ({ selectedTags, allTags, observeCovers }) => {
  const items = ref([]);
  const parents = ref([]);
  const loading = ref(false);
  const previewTag = ref(null); // 未筛选时，展示“精选”最高频标签的条目
  let lastPreviewAt = 0;

  // 未筛选时，加载“精选”：条目最多的那个标签下的内容，填充浏览态
  const loadPreview = async () => {
    const top = [...allTags()].sort((a, b) => b.count - a.count)[0];
    if (!top) {
      items.value = [];
      parents.value = [];
      previewTag.value = null;
      return;
    }
    // 短时间内的同标签重访不重复拉取（避免反复切页时刷新闪烁）
    if (previewTag.value?.id === top.id && items.value.length && Date.now() - lastPreviewAt < PREVIEW_REUSE_MS) {
      return;
    }
    loading.value = true;
    try {
      const res = await invoke("get_tag_items", { tagIds: [top.id], limit: RESULT_LIMIT });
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
    if (!selectedTags().length) {
      previewTag.value = null; // 强制重拉精选，确保回到浏览态时数据干净
      await loadPreview();
      return;
    }
    loading.value = true;
    try {
      const res = await invoke("get_tag_items", {
        tagIds: selectedTags().map((t) => t.id),
        limit: RESULT_LIMIT,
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

  const resultsVisible = computed(() => selectedTags().length > 0 || !!previewTag.value);

  // ===== 结果分组（与搜索页同款三段式） =====
  const tagComics = computed(() =>
    items.value
      .filter((r) => r.kind === "comic")
      .map((r) => ({
        id: r.id,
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
          parentName: parent?.name || String(parentKey).split(/[\\/]/).filter(Boolean).pop() || "未知目录",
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

  return { items, loading, previewTag, loadPreview, refreshItems, resultsVisible, tagComics, tagPacks, tagFileGroups };
};
