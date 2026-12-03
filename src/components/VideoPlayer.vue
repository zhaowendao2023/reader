<script setup>
import { invoke } from "@tauri-apps/api/core";
import { Window } from "@tauri-apps/api/window";
import { useBooks } from "../store/loadBooks";
import { useSettings } from "../store/settings";
import { covers, canonKey } from "../store/browserCache";
import { flushProgress } from "../utils/progress";
import { closeContextMenu } from "../utils/contextMenu";
import { enterSystemUIImmersive, exitSystemUIImmersive } from "../utils/systemBar";
// 播放会话（命令/轮询/续播/音量倍速）与时间格式化都在 videoSession 里，
// 本组件只保留视图状态：舞台、手势、控制栏、播放列表、全屏。
import { SPEED_OPTIONS, fmt, useVideoSession } from "../utils/videoSession";
import Icon from "./Icon.vue";

defineOptions({ name: "VideoPlayer" });

const route = useRoute();
const router = useRouter();
const appWindow = new Window("main");
const booksStore = useBooks();
const settings = useSettings();
// 视频后端命令前缀：Android 走 VideoPlugin（video_*），桌面走 mpv（mpv_*）。
// 两边命令语义 1:1 对齐，UI/轮询逻辑完全复用。
const isAndroid = computed(() => booksStore.platform === "android");
const vcmd = (name) => (isAndroid.value ? `video_${name}` : `mpv_${name}`);

const stage = ref(null);
const hole = reactive({ x: 0, y: 0, w: 0, h: 0 });
const playlistOpen = ref(false);
const chromeVisible = ref(true);
const fullscreen = ref(false);
const dragPos = ref(null);
const volumeOpen = ref(false);
const speedOpen = ref(false);
const brightness = ref(100);
// 移动端手势：横滑进度、左半屏上下滑亮度、右半屏上下滑音量、长按临时 2×。
const gesture = reactive({
  active: false,
  moved: false,
  direction: null, // horizontal | vertical
  type: "volume", // brightness | volume
  side: "left",
  value: 0,
  startX: 0,
  startY: 0,
  lastY: 0,
  startPosition: 0,
  previewPosition: null,
  pressTimer: null,
  longPressActive: false,
});
// 长按临时加速：触屏与键盘共用，restore 记录按下前的固定倍速。
const pressSpeed = reactive({ active: false, restore: 1 });
const playbackHud = reactive({
  visible: false,
  type: "seek",
  side: "center",
  icon: "",
  primary: "",
  secondary: "",
  // 0-100，有值时才画胶囊底部的进度条（亮度/音量/进度预览）。
  value: null,
  hideTimer: null,
});

let timer = null;
let idleTimer = null;
let chromeResizeTimer = null;
let brightnessTimer = null;
let resizeRaf = null;
let stageObserver = null;

const showPlaybackHud = ({ type, side = "center", icon = "", primary, secondary = "", value = null, hold = false }) => {
  playbackHud.type = type;
  playbackHud.side = side;
  playbackHud.icon = icon;
  playbackHud.primary = primary;
  playbackHud.secondary = secondary;
  playbackHud.value = value;
  playbackHud.visible = true;
  clearTimeout(playbackHud.hideTimer);
  if (!hold) {
    playbackHud.hideTimer = setTimeout(() => {
      playbackHud.visible = false;
    }, 900);
  }
};

const hidePlaybackHud = () => {
  clearTimeout(playbackHud.hideTimer);
  playbackHud.visible = false;
};

const rect = () => {
  const r = stage.value?.getBoundingClientRect();
  if (!r) return { x: 0, y: 0, width: 0, height: 0 };
  const dpr = window.devicePixelRatio || 1;
  return {
    x: Math.round(r.x * dpr),
    y: Math.round(r.y * dpr),
    width: Math.round(r.width * dpr),
    height: Math.round(r.height * dpr),
  };
};

const backdropStyle = computed(() => ({
  "--hole-x": `${hole.x}px`,
  "--hole-y": `${hole.y}px`,
  "--hole-w": `${hole.w}px`,
  "--hole-h": `${hole.h}px`,
}));

const syncHole = () => {
  const r = stage.value?.getBoundingClientRect();
  if (!r) return;
  hole.x = Math.round(r.left);
  hole.y = Math.round(r.top);
  hole.w = Math.round(r.width);
  hole.h = Math.round(r.height);
};

/* ===== 自动隐藏控件 ===== */
// 会话（播放/暂停/音量/倍速）和手势都会唤醒控制栏，因此先于 useVideoSession 定义。
function pokeChrome() {
  chromeVisible.value = true;
  clearTimeout(idleTimer);
  clearTimeout(chromeResizeTimer);
  chromeResizeTimer = setTimeout(onResize, 360);
  idleTimer = setTimeout(() => {
    if (!playlistOpen.value && !volumeOpen.value && !speedOpen.value) {
      chromeVisible.value = false;
      clearTimeout(chromeResizeTimer);
      chromeResizeTimer = setTimeout(onResize, 360);
    }
  }, 3000);
}

const session = useVideoSession({
  vcmd,
  rect,
  route,
  hud: { show: showPlaybackHud },
  pokeChrome,
  // 长按临时倍速期间，轮询到的真实倍速不覆盖显示值。
  isLongPressing: () => pressSpeed.active,
  speedSetting: () => settings.videoPlaybackSpeed,
  saveSpeedSetting: (speed) => settings.setVideoPlaybackSpeed(speed),
});

const {
  currentFile,
  files,
  index,
  state,
  error,
  loading,
  volume,
  playbackSpeed,
  volumeIcon,
  speedLabel,
  isPlaylist,
  play,
  loadPath,
  playIndex,
  next,
  prev,
  poll,
  togglePause,
  setPaused,
  seekTo,
  seekBy,
  saveNow,
  invokeSpeed,
  setFixedSpeed,
  loadVolume,
  pushVolume,
  applyVolume,
  onVolumeInput,
  adjustVolume,
  toggleMute,
} = session;


const fileName = computed(() => {
  const p = currentFile.value;
  if (!p) return "";
  return p.split(/[\\/]/).pop() || p;
});

const seekFill = computed(() => {
  const dur = state.value?.duration || 0;
  const pos = dragPos.value ?? state.value?.position ?? 0;
  if (!dur) return 0;
  return Math.min(100, Math.max(0, (pos / dur) * 100));
});

const chooseSpeed = (speed) => {
  speedOpen.value = false;
  setFixedSpeed(speed);
};

const commitSeek = () => {
  if (dragPos.value != null) {
    seekTo(dragPos.value);
    dragPos.value = null;
    void saveNow();
  }
};

/* ===== 移动端手势：横滑进度 / 纵滑亮度音量 / 长按 2× ===== */
const TOUCH_MOVE_THRESHOLD = 12;
const TOUCH_DIRECTION_RATIO = 1.2;
// 长按阈值取国内播放器实测区间（B 站约 300ms、华为 UX 标准 400-650ms）的偏快档，
// 按住触发倍速时不会先愣一下。
const LONG_PRESS_MS = 350;
// 手势后短暂抑制合成 click/dblclick，避免滑动/长按结束时误触控制栏。
let gestureSuppressUntil = 0;
// 双击判定窗口：首击立即生效，窗口内的第二击交给 dblclick 合并处理。
const DOUBLE_TAP_MS = 300;
let lastTapAt = 0;
let secondTapSuppressed = false;
// 桌面首击前的暂停态：双击要按目标值撤销首击，toggle 会读到同一份快照而抵消不掉。
let tapPausedBefore = null;
const resetTapState = () => {
  lastTapAt = 0;
  secondTapSuppressed = false;
  tapPausedBefore = null;
};

const pushBrightness = () => {
  clearTimeout(brightnessTimer);
  brightnessTimer = setTimeout(() => {
    invoke(vcmd("set_screen_brightness"), { brightness: brightness.value }).catch((e) => (error.value = String(e)));
  }, 40);
};

const clearLongPressTimer = () => {
  clearTimeout(gesture.pressTimer);
  gesture.pressTimer = null;
};

// 长按临时加速的目标档位：已经 2× 及以上就提到 3×，否则提到 2×。
// 触屏长按与桌面按住右方向键共用这一条规则，避免两端手感分叉。
const pressSpeedTarget = () => ((Number(playbackSpeed.value) || 1) >= 2 ? 3 : 2);

// 长按加速的开始/结束只有这一对入口。gesture.longPressActive 只表示"触屏正在长按"，
// 键盘按住不经过手势层，所以进行中状态由 pressSpeed.active 统一承载。
const beginPressSpeed = (hint = "松手恢复") => {
  if (pressSpeed.active || !currentFile.value) return;
  pressSpeed.active = true;
  pressSpeed.restore = playbackSpeed.value;
  const target = pressSpeedTarget();
  showPlaybackHud({ type: "speed", primary: `${target}× 加速播放`, secondary: hint, hold: true });
  invokeSpeed(target)
    .then((actual) => {
      if (pressSpeed.active) playbackSpeed.value = actual;
    })
    .catch((e) => {
      pressSpeed.active = false;
      hidePlaybackHud();
      error.value = String(e);
    });
};

const endPressSpeed = () => {
  if (!pressSpeed.active) return;
  const restore = pressSpeed.restore;
  pressSpeed.active = false;
  hidePlaybackHud();
  invokeSpeed(restore)
    .then((actual) => (playbackSpeed.value = actual))
    .catch((e) => (error.value = String(e)));
};

const startTemporarySpeed = () => {
  if (!gesture.active || gesture.moved || gesture.longPressActive || !currentFile.value) return;
  gesture.longPressActive = true;
  gestureSuppressUntil = Date.now() + 600;
  resetTapState();
  // 触屏上继续横向滑动会切到进度预览，所以提示带出口；键盘没有这条路径。
  beginPressSpeed("横滑可快进");
};

const stopTemporarySpeed = () => {
  if (!gesture.longPressActive) return;
  gesture.longPressActive = false;
  endPressSpeed();
};

const onStageTouchStart = (e) => {
  if (!isAndroid.value) return;
  if (e.target?.closest?.("button, input, a, .playlist, .top-chrome, .bottom-chrome")) return;
  if (e.touches?.length !== 1) {
    onStageTouchCancel();
    return;
  }
  const t = e.touches?.[0];
  if (!t) return;
  const r = stage.value?.getBoundingClientRect();
  if (!r) return;
  gesture.active = true;
  gesture.moved = false;
  gesture.direction = null;
  gesture.startX = t.clientX;
  gesture.startY = t.clientY;
  gesture.lastY = t.clientY;
  gesture.startPosition = Number(state.value?.position) || 0;
  gesture.previewPosition = null;
  gesture.side = t.clientX < r.left + r.width / 2 ? "left" : "right";
  gesture.type = gesture.side === "left" ? "brightness" : "volume";
  gesture.value = gesture.type === "brightness" ? brightness.value : volume.value;
  clearLongPressTimer();
  gesture.pressTimer = setTimeout(startTemporarySpeed, LONG_PRESS_MS);
};

const onStageTouchMove = (e) => {
  if (!isAndroid.value || !gesture.active) return;
  const t = e.touches?.[0];
  if (!t || e.touches.length !== 1) {
    onStageTouchCancel();
    return;
  }
  const dx = t.clientX - gesture.startX;
  const dy = t.clientY - gesture.startY;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (!gesture.direction) {
    if (Math.max(ax, ay) < TOUCH_MOVE_THRESHOLD) return;
    if (ax >= ay * TOUCH_DIRECTION_RATIO) gesture.direction = "horizontal";
    else if (ay >= ax * TOUCH_DIRECTION_RATIO) gesture.direction = "vertical";
    else return;
    gesture.moved = true;
    clearLongPressTimer();
    // 长按已经触发 2× 后再滑动，交棒给正常的滑动手势：倍速与快进不叠加。
    // 长按期间播放已前进，重设起点，否则松手会跳回按下的那一刻。
    if (gesture.longPressActive) {
      stopTemporarySpeed();
      gesture.startPosition = Number(state.value?.position) || gesture.startPosition;
    }
    gestureSuppressUntil = Date.now() + 500;
    resetTapState();
  }

  if (gesture.direction === "horizontal") {
    const duration = Number(state.value?.duration) || 0;
    const r = stage.value?.getBoundingClientRect();
    if (duration > 0 && r?.width) {
      const span = Math.max(15, Math.min(120, duration * 0.25));
      const target = Math.max(0, Math.min(duration, gesture.startPosition + (dx / r.width) * span));
      gesture.previewPosition = target;
      dragPos.value = target;
      showPlaybackHud({
        type: "seek-preview",
        icon: dx < 0 ? "skip-back" : "skip-forward",
        primary: dx < 0 ? "向后滑动" : "向前滑动",
        secondary: `${fmt(target)} / ${fmt(duration)}`,
        value: duration > 0 ? (target / duration) * 100 : null,
        hold: true,
      });
    }
    e.preventDefault();
    return;
  }

  const delta = (-(t.clientY - gesture.lastY) / (window.innerHeight || 720)) * 200;
  gesture.lastY = t.clientY;
  gesture.value = Math.max(0, Math.min(100, gesture.value + delta));
  const v = Math.round(gesture.value);
  if (gesture.type === "brightness") {
    brightness.value = v;
    pushBrightness();
    showPlaybackHud({ type: "brightness", side: "left", icon: "sun", primary: `亮度 ${v}`, value: v });
  } else {
    // 手势音量走会话的 applyVolume，与滚轮/滑杆共用同一套 HUD 与非零值记忆。
    applyVolume(v, { primary: `音量 ${v}`, quiet: true });
  }
  e.preventDefault();
};

const onStageTouchEnd = () => {
  if (!gesture.active) return;
  clearLongPressTimer();
  const wasLongPress = gesture.longPressActive;
  stopTemporarySpeed();
  if (gesture.direction === "horizontal" && gesture.previewPosition != null) {
    const target = gesture.previewPosition;
    dragPos.value = null;
    void seekTo(target).then((applied) => {
      if (applied != null) void saveNow();
    });
    showPlaybackHud({
      type: "seek",
      icon: target < gesture.startPosition ? "skip-back" : "skip-forward",
      primary: target < gesture.startPosition ? "已快退" : "已快进",
      secondary: `${fmt(target)} / ${fmt(state.value?.duration || 0)}`,
    });
  }
  gesture.active = false;
  if (gesture.moved || wasLongPress) {
    gestureSuppressUntil = Date.now() + 400;
  }
  gesture.moved = false;
  gesture.direction = null;
  gesture.previewPosition = null;
};

const onStageTouchCancel = () => {
  clearLongPressTimer();
  stopTemporarySpeed();
  dragPos.value = null;
  gesture.active = false;
  gesture.moved = false;
  gesture.direction = null;
  gesture.previewPosition = null;
  gestureSuppressUntil = Date.now() + 400;
};

const gestureSuppressed = () => Date.now() < gestureSuppressUntil;

const onWheel = (e) => {
  if (!e.deltaY || e.target?.closest?.(".playlist, .volume-pop, .speed-pop")) return;
  const step = Math.max(1, Math.round(Math.abs(e.deltaY) / 20));
  adjustVolume(e.deltaY < 0 ? step : -step);
  e.preventDefault();
};

const toggleVolume = () => {
  volumeOpen.value = !volumeOpen.value;
  if (volumeOpen.value) speedOpen.value = false;
  if (volumeOpen.value) loadVolume();
  pokeChrome();
};

const toggleSpeed = () => {
  speedOpen.value = !speedOpen.value;
  if (speedOpen.value) volumeOpen.value = false;
  pokeChrome();
};

// 平台单击语义：桌面切换暂停，移动端切换控制栏显隐（不打断播放）。
const applyStageTap = () => {
  if (isAndroid.value) {
    if (chromeVisible.value) {
      // 已显示 → 立即隐藏（不等 idle 自动隐藏）
      chromeVisible.value = false;
      clearTimeout(idleTimer);
      clearTimeout(chromeResizeTimer);
      chromeResizeTimer = setTimeout(onResize, 360);
    } else {
      pokeChrome();
    }
    return;
  }
  if (state.value) {
    tapPausedBefore = state.value.paused;
    setPaused(!tapPausedBefore);
  }
  pokeChrome();
};

// 撤销首击：桌面按记录值恢复暂停态，移动端再切一次控制栏即回到原状。
const undoStageTap = () => {
  if (isAndroid.value) {
    applyStageTap();
    return;
  }
  const before = tapPausedBefore;
  tapPausedBefore = null;
  if (before != null) setPaused(before);
};

const onStageClick = (e) => {
  if (gestureSuppressed()) return;
  const tag = (e.target?.tagName || "").toLowerCase();
  if (
    tag === "button" ||
    tag === "input" ||
    tag === "a" ||
    e.target?.closest?.(".playlist, .speed-wrap, .volume-wrap")
  ) return;
  if (speedOpen.value || volumeOpen.value) {
    speedOpen.value = false;
    volumeOpen.value = false;
    pokeChrome();
    return;
  }
  // 单击立即生效，不空等双击判定窗口；窗口内的第二击跳过，
  // 由 dblclick 抵消首击副作用后再执行自己的动作。
  const now = Date.now();
  if (now - lastTapAt < DOUBLE_TAP_MS) {
    secondTapSuppressed = true;
    lastTapAt = 0;
    return;
  }
  secondTapSuppressed = false;
  lastTapAt = now;
  applyStageTap();
};

const onStageDblClick = (e) => {
  if (gestureSuppressed()) return;
  // 仅当第二击被跳过时才需要抵消首击：慢速双击两击都已生效，净效果已归零。
  const undoFirstTap = secondTapSuppressed;
  // 先撤销再清状态：undoStageTap 依赖 tapPausedBefore。
  if (undoFirstTap) undoStageTap();
  resetTapState();
  if (isAndroid.value) {
    const r = stage.value?.getBoundingClientRect();
    const x = r?.width ? (e.clientX - r.left) / r.width : 0.5;
    if (x < 1 / 3) seekBy(-settings.videoSeekSeconds);
    else if (x > 2 / 3) seekBy(settings.videoSeekSeconds);
    else togglePause();
    pokeChrome();
  } else {
    toggleFullscreen();
  }
};

// 舞台尺寸变化要同步给原生播放器窗口；用 rAF 合并 resize/布局抖动。
function onResize() {
  if (resizeRaf != null) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    syncHole();
    if (!currentFile.value) return;
    invoke(vcmd("set_bounds"), { id: 0, ...rect() }).catch((e) => (error.value = String(e)));
  });
}

const goBack = async () => {
  if (fullscreen.value) {
    fullscreen.value = false;
    try {
      await appWindow.setFullscreen(false);
    } catch (e) {
      // ignore exit-fullscreen failure and continue navigation
    }
  }
  await saveNow();
  await flushProgress();
  if (window.history.length > 1) router.back();
  else router.push("/");
};

/* ===== 播放列表抽屉 ===== */
const togglePlaylist = async () => {
  playlistOpen.value = !playlistOpen.value;
  if (playlistOpen.value) {
    speedOpen.value = false;
    volumeOpen.value = false;
  }
  pokeChrome();
  await nextTick();
  setTimeout(onResize, 380);
};

/* ===== 全屏 ===== */
const toggleFullscreen = async () => {
  const target = !fullscreen.value;
  fullscreen.value = target;
  try {
    await appWindow.setFullscreen(target);
  } catch (e) {
    fullscreen.value = !target;
  }
  pokeChrome();
  onResize();
  await nextTick();
  setTimeout(onResize, 420);
};

// 鼠标移动显示控制条仅桌面有效：Android 触摸的微小移动会触发 pointermove
// 干扰单击切换逻辑（显示后又被单击立即隐藏），移动端无需此行为。
const onPointerMove = () => {
  if (isAndroid.value) return;
  pokeChrome();
};

/* ===== 键盘快捷键 ===== */
// 桌面端的「长按」落在右方向键上：按住超过 LONG_PRESS_MS 进入临时加速，
// 短按仍是快进，两者共存靠松开时判断有没有真的提速过。
let keyHoldTimer = null;
let keyHoldBoosted = false;

const clearKeyHold = () => {
  clearTimeout(keyHoldTimer);
  keyHoldTimer = null;
};

const onKey = (e) => {
  const tag = (e.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || e.target?.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.code) {
    case "Space":
    case "KeyK":
      e.preventDefault();
      togglePause();
      break;
    case "ArrowLeft":
    case "KeyJ":
      e.preventDefault();
      seekBy(-settings.videoSeekSeconds);
      break;
    case "ArrowRight":
      e.preventDefault();
      // 按住会持续触发 keydown，重复事件不能重启计时器。
      if (e.repeat) break;
      clearKeyHold();
      keyHoldBoosted = false;
      keyHoldTimer = setTimeout(() => {
        keyHoldTimer = null;
        keyHoldBoosted = true;
        beginPressSpeed();
      }, LONG_PRESS_MS);
      break;
    case "KeyL":
      e.preventDefault();
      seekBy(settings.videoSeekSeconds);
      break;
    case "ArrowUp":
      e.preventDefault();
      adjustVolume(5);
      break;
    case "ArrowDown":
      e.preventDefault();
      adjustVolume(-5);
      break;
    case "PageUp":
    case "KeyP":
      e.preventDefault();
      prev();
      break;
    case "PageDown":
    case "KeyN":
      e.preventDefault();
      next();
      break;
    case "KeyM":
      e.preventDefault();
      toggleMute();
      break;
    case "KeyF":
      e.preventDefault();
      toggleFullscreen();
      break;
    case "Escape":
      if (playlistOpen.value || volumeOpen.value || speedOpen.value) {
        playlistOpen.value = false;
        volumeOpen.value = false;
        speedOpen.value = false;
        pokeChrome();
        setTimeout(onResize, 380);
      } else if (fullscreen.value) {
        toggleFullscreen();
      }
      break;
  }
};

// 右方向键松开：提速过就只恢复倍速，没提速过才算一次快进。
const onKeyUp = (e) => {
  if (e.code !== "ArrowRight") return;
  const boosted = keyHoldBoosted;
  clearKeyHold();
  keyHoldBoosted = false;
  if (boosted) {
    endPressSpeed();
    return;
  }
  const tag = (e.target?.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || e.target?.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  seekBy(settings.videoSeekSeconds);
};

// 切走窗口时 keyup 收不到，必须兜底恢复，否则倍速会一直停在加速档。
const onWindowBlur = () => {
  clearKeyHold();
  if (!keyHoldBoosted) return;
  keyHoldBoosted = false;
  endPressSpeed();
};

onMounted(async () => {
  enterSystemUIImmersive();
  document.documentElement.classList.add("video-mode");
  appWindow.setBackgroundColor([0, 0, 0, 0]).catch(() => {});
  appWindow.show().catch(() => {});
  appWindow.setFocus().catch(() => {});
  appWindow.isFullscreen().then((v) => (fullscreen.value = v)).catch(() => {});
  timer = setInterval(poll, 500);
  window.addEventListener("resize", onResize);
  window.addEventListener("mousemove", onPointerMove, { passive: true });
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("wheel", onWheel, { passive: false });
  stageObserver = new ResizeObserver(onResize);
  if (stage.value) stageObserver.observe(stage.value);
  pokeChrome();
  await session.loadFromQuery();
  onResize();
});

watch(
  () => route.query.path,
  async (path) => {
    if (typeof path === "string" && path && path !== currentFile.value) {
      await saveNow();
      loadPath(isPlaylist.value && route.query.dir ? route.query.dir : path);
    }
  }
);

onUnmounted(() => {
  session.dispose();
  closeContextMenu();
  exitSystemUIImmersive();
  void (async () => {
    await saveNow();
    await flushProgress();
  })();
  document.documentElement.classList.remove("video-mode");
  appWindow
    .isFullscreen()
    .then((v) => {
      if (v) appWindow.setFullscreen(false).catch(() => {});
    })
    .catch(() => {});
  clearInterval(timer);
  clearTimeout(idleTimer);
  clearTimeout(chromeResizeTimer);
  clearTimeout(brightnessTimer);
  resetTapState();
  clearLongPressTimer();
  clearKeyHold();
  keyHoldBoosted = false;
  hidePlaybackHud();
  gesture.active = false;
  gesture.longPressActive = false;
  stageObserver?.disconnect();
  if (resizeRaf != null) cancelAnimationFrame(resizeRaf);
  window.removeEventListener("resize", onResize);
  window.removeEventListener("mousemove", onPointerMove);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("wheel", onWheel);
  invoke(vcmd("release"), { id: 0 }).catch(() => {});
  invoke(vcmd("stop_all")).catch(() => {});
  // 离开播放页：恢复被手势调整过的屏幕亮度
  invoke(vcmd("reset_screen_brightness")).catch(() => {});
});
</script>

<template>
  <div class="video-page" :class="{ 'is-idle': !chromeVisible, 'has-video': !!currentFile && !!state }">
    <div class="video-backdrop" :style="backdropStyle"></div>

    <header class="top-chrome" data-tauri-drag-region :class="{ 'chrome-hidden': !chromeVisible }">
      <button class="bar-btn" title="返回" @click="goBack">
        <Icon id="arrow-left" :size="20" />
      </button>
      <div class="head-titles" data-tauri-drag-region>
        <h1 class="head-title" data-tauri-drag-region>{{ fileName || "未载入影片" }}</h1>
        <div v-if="state?.codec || files.length > 1" class="head-meta mono">
          <span v-if="files.length > 1">{{ index + 1 }} / {{ files.length }}</span>
          <i v-if="state?.codec && files.length > 1"></i>
          <span v-if="state?.codec">{{ state.codec }}</span>
        </div>
      </div>
      <div class="top-drag" data-tauri-drag-region></div>
      <div class="head-actions">
        <button
          v-if="files.length > 1"
          class="bar-btn"
          :class="{ on: playlistOpen }"
          title="播放列表"
          @click="togglePlaylist"
        >
          <Icon id="list" :size="20" />
        </button>
      </div>
    </header>

    <div class="stage-row">
      <div
        ref="stage"
        class="stage"
        @click="onStageClick"
        @dblclick="onStageDblClick"
        @touchstart="onStageTouchStart"
        @touchmove="onStageTouchMove"
        @touchend="onStageTouchEnd"
        @touchcancel="onStageTouchCancel"
      >
        <div v-if="loading" class="stage-note">
          <Icon id="loader-circle" :size="22" class="spin" />
          <span>正在载入影片</span>
        </div>
        <div v-else-if="!currentFile" class="stage-note">{{ error || "未找到视频文件" }}</div>
        <div v-else-if="!state" class="stage-note">等待画面信号</div>
        <div v-else-if="!state.playing && !state.paused && !state.duration" class="stage-note">
          {{ error || "播放已结束" }}
        </div>
      </div>
    </div>

    <!-- 统一播放 HUD：进退、播放、倍速、亮度与音量 -->
    <transition name="hud">
      <div
        v-if="playbackHud.visible"
        class="playback-hud"
        :class="['is-' + playbackHud.type, 'at-' + playbackHud.side]"
      >
        <span v-if="playbackHud.icon" class="hud-icon">
          <Icon :id="playbackHud.icon" :size="playbackHud.type === 'transport' ? 34 : 20" />
        </span>
        <div v-if="playbackHud.type !== 'transport'" class="hud-text">
          <span class="hud-primary">{{ playbackHud.primary }}</span>
          <span v-if="playbackHud.secondary" class="hud-secondary mono">{{ playbackHud.secondary }}</span>
        </div>
        <span v-if="playbackHud.value != null" class="hud-track">
          <i :style="{ width: playbackHud.value + '%' }"></i>
        </span>
      </div>
    </transition>

    <footer class="bottom-chrome" :class="{ 'chrome-hidden': !chromeVisible }">
      <div class="bar">
        <div class="bar-transport">
          <button v-if="files.length > 1" class="bar-btn" title="上一个" @click="prev">
            <Icon id="skip-back" :size="20" />
          </button>
          <button v-if="state" class="bar-btn play" :title="state.paused ? '播放' : '暂停'" @click="togglePause">
            <Icon :id="state.paused ? 'play' : 'pause'" :size="26" />
          </button>
          <button v-else class="bar-btn play" disabled title="暂停">
            <Icon id="play" :size="26" />
          </button>
          <button v-if="files.length > 1" class="bar-btn" title="下一个" @click="next">
            <Icon id="skip-forward" :size="20" />
          </button>
        </div>

        <div class="bar-progress">
          <span class="seek-time mono">{{ state ? fmt(dragPos ?? state.position) : "--:--" }}</span>
          <input
            v-if="state"
            type="range"
            class="seek"
            :min="0"
            :max="state.duration || 0"
            :value="dragPos ?? state.position"
            step="0.1"
            :style="{ '--fill': seekFill + '%' }"
            @input="dragPos = Number($event.target.value)"
            @change="commitSeek"
            @pointerup="commitSeek"
            @keyup="commitSeek"
          />
          <span class="seek-time mono dur">{{ state ? fmt(state.duration) : "--:--" }}</span>
        </div>

        <div class="bar-side">
          <span v-if="error" class="bar-err">{{ error }}</span>
          <div class="speed-wrap">
            <button
              class="bar-btn speed-btn mono"
              :class="{ on: speedOpen }"
              :title="speedOpen ? '收起倍速' : '播放倍速'"
              @click="toggleSpeed"
            >
              {{ speedLabel }}
            </button>
            <div v-if="speedOpen" class="speed-pop" @pointerdown.stop>
              <button
                v-for="speed in SPEED_OPTIONS"
                :key="speed"
                class="speed-option mono"
                :class="{ active: playbackSpeed === speed }"
                @click="chooseSpeed(speed)"
              >
                {{ speed }}×
              </button>
            </div>
          </div>
          <div class="volume-wrap">
            <button class="bar-btn" :title="volumeOpen ? '收起音量' : '音量'" @click="toggleVolume">
              <Icon :id="volumeIcon" :size="20" />
            </button>
            <div v-if="volumeOpen" class="volume-pop" @pointerdown.stop>
              <span class="volume-num mono">{{ volume }}</span>
              <div class="volume-slider-box">
                <input
                  type="range"
                  class="volume-slider"
                  min="0"
                  max="100"
                  step="1"
                  :value="volume"
                  :style="{ '--fill': volume + '%' }"
                  @input="onVolumeInput"
                />
              </div>
            </div>
          </div>
          <button class="bar-btn" :title="fullscreen ? '退出全屏' : '全屏'" @click="toggleFullscreen">
            <Icon :id="fullscreen ? 'minimize' : 'maximize'" :size="20" />
          </button>
        </div>
      </div>
    </footer>

    <!-- 控制栏隐藏时的迷你进度条：只读、不拦截点击，让用户随时知道播到哪 -->
    <div v-if="!chromeVisible && state?.duration" class="mini-seek" aria-hidden="true">
      <span class="mini-seek-fill" :style="{ width: seekFill + '%' }"></span>
    </div>

    <!-- 播放列表：右侧滑出的面板，点遮罩收起 -->
    <transition name="fade">
      <div v-if="playlistOpen" class="panel-scrim" @click="togglePlaylist"></div>
    </transition>
    <aside
      class="playlist"
      :class="{ open: playlistOpen }"
    >
      <div class="pl-head">
        <span class="pl-title">播放列表</span>
        <span class="pl-count mono">{{ files.length }}</span>
        <button class="pl-close" title="收起" @click="togglePlaylist">
          <Icon id="x" :size="18" />
        </button>
      </div>
      <ul class="pl-list">
        <li
          v-for="(f, i) in files"
          :key="f.path"
          class="pl-item"
          :class="{ active: i === index }"
          :data-key="f.path"
          @click="playIndex(i)"
        >
          <span class="pl-idx mono">{{ String(i + 1).padStart(2, "0") }}</span>
          <img
            v-if="covers[canonKey(f.path)]"
            :src="covers[canonKey(f.path)]"
            class="pl-thumb"
            alt=""
            loading="lazy"
            decoding="async"
          />
          <span class="pl-name">{{ f.name }}</span>
          <Icon v-if="i === index" id="play" :size="13" class="pl-play" />
        </li>
      </ul>
    </aside>
  </div>
</template>

<style scoped lang="scss" src="./VideoPlayer.scss"></style>
