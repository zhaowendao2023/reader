import { invoke } from "@tauri-apps/api/core";

/**
 * Android 系统栏（状态栏 + 导航栏）控制：沉浸式内容页隐藏，其余页面透明显示。
 *
 * 原生侧把系统栏固定为透明 + edge-to-edge，这里只负责三件事：
 * 切换显隐、把占用高度同步为 :root 上的 --sys-top / --sys-bottom、
 * 主题切换时刷新图标明暗。桌面端 / 非 Android：命令是 no-op 且恒返回 {0,0}。
 */
const IS_ANDROID = /Android/i.test(navigator.userAgent);

let desired = { immersive: false, isDark: true }; // 最新期望态
let sent = null; // 已成功下发的态
let busy = false;

// 系统栏占用高度的 CSS 变量（px）。普通页需要让内容从它们下方开始。
const setBarVars = (top, bottom) => {
  const root = document.documentElement;
  root.style.setProperty("--sys-top", `${Math.round(top || 0)}px`);
  root.style.setProperty("--sys-bottom", `${Math.round(bottom || 0)}px`);
};

// 重新读取系统栏 inset。显示态切过来后 inset 要一帧后才稳定，
// 所以 setImmersive 结束后稍等再读一次。
async function refreshInsets() {
  if (!IS_ANDROID) return;
  try {
    const r = await invoke("get_system_bar_insets");
    setBarVars(r?.top ?? 0, r?.bottom ?? 0);
  } catch (e) {
    // 桌面/桥未就绪：静默
  }
}

// 串行下发并总是收敛到最新期望态：连续切换（如快速进出内容页）时
// 不丢最后一下，最终系统栏状态与当前页面一致。
async function flush() {
  if (busy || !IS_ANDROID) return;
  busy = true;
  try {
    while (sent?.immersive !== desired.immersive || sent?.isDark !== desired.isDark) {
      const target = desired;
      try {
        await invoke("set_system_bars", target);
        sent = target;
      } catch (e) {
        // 无此命令/插件或桥尚未就绪：静默；不标记 sent，稍后重试
        return;
      }
    }
    // 状态已到位后同步 inset（切到显示态需等原生布局帧）
    await new Promise((r) => setTimeout(r, 60));
    await refreshInsets();
  } finally {
    busy = false;
    if (sent?.immersive !== desired.immersive || sent?.isDark !== desired.isDark) {
      void flush(); // 期间又有新请求，续跑
    }
  }
}

let bound = false;
// 旋转/窗口尺寸变化会让系统栏 inset 变化，重新拉取最新值
function bindResize() {
  if (bound || !IS_ANDROID) return;
  bound = true;
  window.addEventListener("resize", () => void refreshInsets());
  window.addEventListener("orientationchange", () => void refreshInsets());
  window.addEventListener("focus", () => void refreshInsets());
}

/** 主题切换：记录并刷新系统栏图标明暗（配合 App.vue 主题 watch 调用）。 */
export function syncSystemUiTheme(dark) {
  desired = { ...desired, isDark: Boolean(dark) };
  bindResize();
  void flush();
}

/** 进入沉浸式内容页（隐藏系统栏），重复调用幂等。 */
export function enterSystemUIImmersive() {
  desired = { ...desired, immersive: true };
  bindResize();
  void flush();
}

/** 离开沉浸式内容页（显示透明系统栏）。 */
export function exitSystemUIImmersive() {
  desired = { ...desired, immersive: false };
  bindResize();
  void flush();
}