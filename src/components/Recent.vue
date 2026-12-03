<script setup>
import { invoke } from "@tauri-apps/api/core";
import { covers } from "../store/browserCache";
import { useSettings } from "../store/settings";
import { useLazyCovers } from "../utils/lazyCovers";
import { openLibraryItem } from "../utils/open";
import { getProgressMap } from "../utils/progress";
import { buildRecentItems, recentScopeOf, recentTimeLabel } from "../utils/recent";
import Icon from "./Icon.vue";
import BookCover from "./BookCover.vue";
import MediaCover from "./MediaCover.vue";

defineOptions({ name: "Recent" });

const route = useRoute();
const router = useRouter();
const settings = useSettings();

const scope = computed(() => recentScopeOf(route.query.scope));
const items = ref([]);
const loading = ref(false);

const lazyCovers = useLazyCovers({
  selector: ".recent-page .book-cover, .recent-page .media-cover",
});
const observeCovers = () => lazyCovers.observe();

const coverSrc = (item) => covers[item.key] || "";

const metaText = (item) =>
  [item.typeLabel, item.progressLabel, recentTimeLabel(item.ts)].filter(Boolean).join(" · ");

const load = async () => {
  loading.value = true;
  try {
    const [rows, progress] = await Promise.all([invoke("list_items"), getProgressMap()]);
    items.value = buildRecentItems(rows, progress, scope.value);
  } catch (error) {
    console.error("最近记录读取失败:", error);
    items.value = [];
  } finally {
    loading.value = false;
  }
  observeCovers();
};

const openItem = (item) => {
  const dir = item.kind === "video" || item.kind === "image" ? item.parentPath : item.path;
  return openLibraryItem(item, {
    dir,
    playlist: true,
    back: "recent",
    scope: scope.value === "all" ? "" : scope.value,
  });
};

const goBack = () => {
  if (window.history.length > 1) router.back();
  else router.push("/");
};

let firstActivate = true;
onMounted(load);
onActivated(() => {
  // 首次激活由 onMounted 加载；之后每次回来刷新时间排序。
  if (firstActivate) {
    firstActivate = false;
    observeCovers();
    return;
  }
  load();
});
onDeactivated(() => lazyCovers.reset());
onUnmounted(() => lazyCovers.reset());
watch(() => settings.recentView, () => observeCovers());
</script>

<template>
  <div class="recent-page" aria-label="最近">
    <div class="recent-bar">
      <button class="recent-back" title="返回" aria-label="返回" @click="goBack">
        <Icon id="arrow-left" :size="17" />
      </button>
      <div class="recent-switch">
        <button
          class="switch-btn view-wall"
          :class="{ on: settings.recentView === 'wall' }"
          title="封面"
          aria-label="封面"
          @click="settings.setRecentView('wall')"
        >
          <Icon id="grid-2x2" :size="16" />
        </button>
        <button
          class="switch-btn view-list"
          :class="{ on: settings.recentView === 'list' }"
          title="列表"
          aria-label="列表"
          @click="settings.setRecentView('list')"
        >
          <Icon id="list" :size="16" />
        </button>
      </div>
    </div>

    <div v-if="loading" class="recent-state">
      <Icon id="loader-circle" :size="24" class="recent-spin" />
    </div>

    <div v-else-if="!items.length" class="recent-state">
      <Icon id="history" :size="34" />
      <span class="recent-empty-text">还没有记录</span>
    </div>

    <ul v-else-if="settings.recentView === 'wall'" class="recent-wall">
      <li v-for="item in items" :key="item.key" class="recent-cell" @click="openItem(item)">
        <BookCover
          v-if="item.kind === 'comic'"
          :src="coverSrc(item)"
          :ext="item.ext"
          :meta="false"
          :data-key="item.key"
          data-kind="comic"
        />
        <MediaCover
          v-else
          :src="coverSrc(item)"
          :kind="item.coverKind"
          :ext="item.ext"
          :meta="false"
          :data-key="item.key"
          :data-kind="item.coverKind"
        />
      </li>
    </ul>

    <ul v-else class="recent-list">
      <li v-for="item in items" :key="item.key" class="recent-row" @click="openItem(item)">
        <span class="recent-thumb">
          <BookCover
            v-if="item.kind === 'comic'"
            :src="coverSrc(item)"
            :ext="item.ext"
            :meta="false"
            :data-key="item.key"
            data-kind="comic"
          />
          <MediaCover
            v-else
            :src="coverSrc(item)"
            :kind="item.coverKind"
            :ext="item.ext"
            :meta="false"
            :data-key="item.key"
            :data-kind="item.coverKind"
          />
        </span>
        <span class="recent-main">
          <span class="recent-name">{{ item.name }}</span>
          <span class="recent-meta mono">{{ metaText(item) }}</span>
        </span>
        <Icon id="chevron-right" :size="14" class="recent-arrow" />
      </li>
    </ul>
  </div>
</template>

<style scoped lang="scss" src="./Recent.scss"></style>
