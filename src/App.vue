<template>
  <div class="app" :class="booksStore.theme ? 'theme-light' : 'theme-dark'">
    <n-config-provider
      :theme="booksStore.theme ? null : darkTheme"
      :theme-overrides="booksStore.theme ? theme.light : theme.dark"
    >
      <n-notification-provider>
        <RouterView v-slot="{ Component }">
          <keep-alive :include="['LayOut']">
            <component :is="Component" />
          </keep-alive>
        </RouterView>
      </n-notification-provider>
    </n-config-provider>
    <ContextMenu />
    <TagEditor />
  </div>
</template>
<script setup>
import { useRoute } from "vue-router";
import { useBooks } from "./store/loadBooks";import { useSettings } from "./store/settings";
import { useRatings } from "./store/ratings";
import { darkTheme } from "naive-ui";
import { ensureCoverCache, cleanupLegacyCoverCache } from "./utils/bookData";
import { openGenericMenu } from "./utils/contextMenu";
import { syncSystemUiTheme } from "./utils/systemBar";
import ContextMenu from "./components/ContextMenu.vue";
import TagEditor from "./components/TagEditor.vue";

const booksStore = useBooks();
const settings = useSettings();
const ratings = useRatings();
const theme = ref({});

// 全局拦截系统右键/长按菜单：卡片上已由 Home 打开条目菜单并 stopPropagation，
// 其余区域一律改为自定义通用菜单。
// 例外：媒体展示/播放阶段（视频、图集、阅读）不弹任何菜单——右键或长按在观看中
// 只会打断画面，且这些页面没有任何条目级操作。
const MEDIA_STAGE_ROUTES = new Set(["VideoPlayer", "MediaViewer", "Reading"]);
const route = useRoute();

const onGlobalContextMenu = (e) => {
  e.preventDefault();
  if (MEDIA_STAGE_ROUTES.has(route.name)) return;
  openGenericMenu(e.clientX, e.clientY);
};

onMounted(() => {
  document.addEventListener("contextmenu", onGlobalContextMenu);
});

onBeforeUnmount(() => {
  document.removeEventListener("contextmenu", onGlobalContextMenu);
});

// 同步主题类到 <html>，确保 body 及全局变量正确切换
watch(
  () => booksStore.theme,
  (v) => {
    document.documentElement.classList.toggle("theme-dark", !v);
    document.documentElement.classList.toggle("theme-light", !!v);
    // 系统栏图标颜色随主题明暗切换（授予透明系统栏）
    syncSystemUiTheme(!v);
  },
  { immediate: true }
);

onBeforeMount(async () => {
  await settings.load();
  await booksStore.loadData();
  // 评分是视图上要立刻能查的全量小表：与库数据一起就绪，
  // 避免菜单/过滤在首帧读到空表而把已评分的条目显示成未评分。
  await ratings.load();
  theme.value = await getTheme();
  await start();
});

async function start() {
  await cleanupLegacyCoverCache();
  await ensureCoverCache();
}
</script>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

:deep(img) {
  /* 深色主题压暗封面：保留静态透明度，避免主题切换时所有封面同时做淡入淡出。 */
  opacity: v-bind("booksStore.theme ? '1' : '0.86'");
}
</style>
