import { createRouter, createWebHashHistory } from "vue-router";

// 外壳内的顶层页面：导航项由 meta.nav 生成，新增页面只改这一处。
const shellChildren = [
  {
    path: "",
    name: "Home",
    component: () => import("@/components/Home.vue"),
    meta: { title: "主界面", nav: { label: "主界面", icon: "home", index: "01" } },
  },
  {
    path: "shelf",
    name: "Shelf",
    component: () => import("@/components/Display.vue"),
    meta: { title: "收藏", nav: { label: "收藏", icon: "star", index: "02" } },
  },
  {
    path: "browse",
    name: "Browse",
    component: () => import("@/components/FileBrowser.vue"),
    meta: { title: "文件夹预览", nav: { label: "文件夹预览", icon: "folder", index: "03" } },
  },
  {
    path: "search",
    name: "Search",
    component: () => import("@/components/SearchPage.vue"),
    meta: { title: "搜索" },
  },
  {
    path: "tags",
    name: "Tags",
    component: () => import("@/components/TagBrowse.vue"),
    meta: { title: "标签", nav: { label: "标签", icon: "tag", index: "04" } },
  },
  {
    path: "settings",
    name: "Settings",
    component: () => import("@/components/Settings.vue"),
    meta: { title: "设置", nav: { label: "设置", icon: "settings", index: "05", foot: true } },
  },
  // 顶栏图标进入，不进导航项。
  {
    path: "recent",
    name: "Recent",
    component: () => import("@/components/Recent.vue"),
    meta: { title: "最近" },
  },
];

const routes = [
  {
    path: "/",
    component: () => import("@/components/LayOut.vue"),
    children: shellChildren,
  },
  {
    path: "/reading/:id",
    name: "Reading",
    component: () => import("@/components/Reading.vue"),
  },
  {
    path: "/video/:id",
    name: "VideoPlayer",
    component: () => import("@/components/VideoPlayer.vue"),
  },
  {
    path: "/media/:id",
    name: "MediaViewer",
    component: () => import("@/components/MediaViewer.vue"),
  },
  {
    path: "/media-pack/:id",
    name: "MediaPack",
    component: () => import("@/components/MediaPack.vue"),
  },
];

export const navItems = shellChildren
  .filter((r) => r.meta?.nav)
  .map(({ name, meta: { nav } }) => ({ name, ...nav }));

const router = createRouter({
  history: createWebHashHistory(),
  routes,
});

export default router;
