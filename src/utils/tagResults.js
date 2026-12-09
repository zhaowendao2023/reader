// 标签结果区：选中标签的交集加载（未选中时加载「精选」），以及结果按
// 漫画 / 目录 / 单文件三段分组的视图模型。
//
// 从 TagBrowse.vue 抽出：加载语义（AND 交集、精选回落、短时间内重访不重复拉取）
// 与左栏标签云无关，和折叠/改名/菜单同处一个文件时容易改坏一处漏另一处。
import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { kindOfRow, nodeShape } from "./libraryView";

const PREVIEW_REUSE_MS = 8000;
// 每页条数：后端 clamp 到 1..200，100 条一页在 158 条时只需两页。
export const PAGE_SIZE = 100;
// 加载失败提示的停留时间：只改按钮文案，不弹 toast。
const LOAD_MORE_ERROR_MS = 2400;

/**
 * @param selectedTags getter，当前选中的标签（空数组表示浏览态）
 * @param allTags      getter，全量标签（精选取条目最多的那个）
 * @param observeCovers 结果列表变化后重启封面懒加载
 */
export const useTagResults = ({ selectedTags, allTags, observeCovers }) => {
  const items = ref([]);
  const parents = ref([]);
  // 交集命中总数（不受分页影响），用于「已显示 N / 共 M」与加载更多判断。
  const total = ref(0);
  const loading = ref(false);
  const loadingMore = ref(false);
  const loadMoreFailed = ref(false);
  let loadMoreErrorTimer = null;
  const previewTag = ref(null); // 未筛选时，展示“精选”最高频标签的条目
  let lastPreviewAt = 0;
  // 快速切换标签时只认最后一次请求：旧响应既不能覆盖新结果，也不能清掉 loading。
  let requestSeq = 0;

  const clearLoadMoreError = () => {
    if (loadMoreErrorTimer) {
      clearTimeout(loadMoreErrorTimer);
      loadMoreErrorTimer = null;
    }
    loadMoreFailed.value = false;
  };

  const fetchPage = (tagIds, offset) =>
    invoke("get_tag_items", { tagIds, limit: PAGE_SIZE, offset });

  const applyPage = (res, append) => {
    total.value = res.total ?? 0;
    const nextItems = res.items || [];
    const nextParents = res.parents || [];
    if (append) {
      items.value = [...items.value, ...nextItems];
      parents.value = [...parents.value, ...nextParents];
    } else {
      items.value = nextItems;
      parents.value = nextParents;
    }
  };

  // 当前结果对应的标签：筛选态用选中标签，浏览态用精选标签。
  const currentTagIds = () =>
    selectedTags().length
      ? selectedTags().map((t) => t.id)
      : previewTag.value
        ? [previewTag.value.id]
        : [];

  // 首页或整页重载。
  const loadFirstPage = async (tagIds) => {
    const seq = ++requestSeq;
    loading.value = true;
    clearLoadMoreError();
    try {
      const res = await fetchPage(tagIds, 0);
      if (seq !== requestSeq) return;
      applyPage(res, false);
    } catch (error) {
      if (seq !== requestSeq) return;
      console.error("TAGS-GET-ITEMS-FAIL", error);
      items.value = [];
      parents.value = [];
      total.value = 0;
    } finally {
      if (seq === requestSeq) {
        loading.value = false;
        observeCovers();
      }
    }
  };

  // 未筛选时，加载“精选”：条目最多的那个标签下的内容，填充浏览态
  const loadPreview = async () => {
    const top = [...allTags()].sort((a, b) => b.count - a.count)[0];
    if (!top) {
      items.value = [];
      parents.value = [];
      total.value = 0;
      previewTag.value = null;
      return;
    }
    // 短时间内的同标签重访不重复拉取（避免反复切页时刷新闪烁）
    if (previewTag.value?.id === top.id && items.value.length && Date.now() - lastPreviewAt < PREVIEW_REUSE_MS) {
      return;
    }
    await loadFirstPage([top.id]);
    // 首页成功才认这次精选；失败时 loadFirstPage 已清空结果。
    previewTag.value = items.value.length ? top : null;
    lastPreviewAt = Date.now();
  };

  const refreshItems = async () => {
    if (!selectedTags().length) {
      previewTag.value = null; // 强制重拉精选，确保回到浏览态时数据干净
      await loadPreview();
      return;
    }
    await loadFirstPage(selectedTags().map((t) => t.id));
  };

  // 追加下一页；items.length 就是后端 offset，避免前端另存游标与总数分叉。
  const loadMore = async () => {
    if (loading.value || loadingMore.value || !items.value.length || items.value.length >= total.value) {
      return;
    }
    const tagIds = currentTagIds();
    if (!tagIds.length) return;
    const seq = requestSeq;
    loadingMore.value = true;
    clearLoadMoreError();
    try {
      const res = await fetchPage(tagIds, items.value.length);
      if (seq !== requestSeq) return; // 期间换了标签/整页刷新，丢弃这一页
      applyPage(res, true);
    } catch (error) {
      if (seq === requestSeq) {
        console.error("TAGS-GET-ITEMS-MORE-FAIL", error);
        // 失败只让按钮短暂变成重试文案，不弹 toast、不清空已有结果。
        loadMoreFailed.value = true;
        loadMoreErrorTimer = setTimeout(() => {
          loadMoreFailed.value = false;
          loadMoreErrorTimer = null;
        }, LOAD_MORE_ERROR_MS);
      }
    } finally {
      loadingMore.value = false;
      if (seq === requestSeq) observeCovers();
    }
  };

  const resultsVisible = computed(() => selectedTags().length > 0 || !!previewTag.value);

  // 已加载条数少于总数 → 还有下一页。
  const hasMore = computed(() => items.value.length < total.value);

  // ===== 结果分组（与搜索页同款三段式） =====
  // 不跨页按拼音重排：后端按页切片，追加页保持页序落到对应段落末尾。
  // 若在这里全量排序，第 2 页的中文条目会插进已显示内容中间，点「加载更多」看不到新增。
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
  );

  const tagPacks = computed(() =>
    items.value
      .filter((r) => r.kind === "pack" || r.kind === "group")
      .map((r) => {
        const k = r.kind === "group" ? { kind: "group", ext: "group" } : kindOfRow(r);
        return nodeShape(r, r.folder || "", k.kind, k.ext);
      })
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
    // 组按首次出现顺序保留，文件按页序追加到组末尾，不重排。
    return Array.from(groups.values());
  });

  return {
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
  };
};
