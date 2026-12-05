import { createApp } from 'vue'
import { createPinia } from 'pinia'; // 导入 Pinia
import App from './App.vue';
import router from './router'

import './assets/global.css'

const pinia = createPinia();
const app = createApp(App);
app.use(pinia)

app.use(router)
app.mount('#app');

/* ===== Android 系统返回键 =====
 * MainActivity 把实体返回键和 Android 13+ 预测性返回都转发到这里。本应用是 hash
 * 路由 SPA，WebView 原生历史不可靠，返回目标由 Vue Router 路由栈判定：
 *   主界面（/）→ 返回 "exit" 让原生退出；其它顶层页 → 回主界面；子页面 → 沿路由栈回退。
 */
const TOP_PAGES = new Set(['/', '/shelf', '/browse', '/search', '/tags', '/settings', '/recent']);
const backStack = [];
let backActive = false;

router.afterEach((to, from) => {
  if (backActive) return;
  if (!from.name) return; // 首次进入，无来源
  if (from.fullPath === to.fullPath) return;
  // 顶层页之间的切换（底部 Tab / 搜索）不压栈，避免 Tab 跳转污染回退历史
  if (TOP_PAGES.has(from.path) && TOP_PAGES.has(to.path)) return;
  backStack.push(from.fullPath);
  if (backStack.length > 64) backStack.shift();
});

const goHome = () => {
  backActive = true;
  router.push('/').finally(() => { backActive = false; });
};

window.__handleAndroidBack = () => {
  const cur = router.currentRoute.value.path;
  // 文件浏览器/收藏页的内部目录层级优先：有子层级时先逐级回退
  if (typeof window.__dirBack === "function" && window.__dirBack()) return;
  if (cur === '/') {
    // 已到最初的界面（主界面）→ 退出应用
    backStack.length = 0;
    return 'exit';
  }
  if (TOP_PAGES.has(cur)) {
    // 顶层页（收藏/文件夹/搜索/标签/设置/最近）→ 回主界面
    backStack.length = 0;
    goHome();
    return;
  }
  // 子页面 → 沿栈回退；栈空（如深链接直达）则回主界面
  const target = backStack.pop();
  if (target && target !== cur) {
    backActive = true;
    router.push(target).finally(() => { backActive = false; });
  } else {
    backStack.length = 0;
    goHome();
  }
};
