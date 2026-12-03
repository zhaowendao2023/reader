<script setup>
import { invoke } from "@tauri-apps/api/core";
import { Window } from "@tauri-apps/api/window";
import { useBooks } from "../store/loadBooks";
import { useSettings } from "../store/settings";
import { covers, canonKey } from "../store/browserCache";
import { flushProgress } from "../utils/progress";
import { closeContextMenu } from "../utils/contextMenu";
import { enterSystemUIImmersive, exitSystemUIImmersive } from "../utils/systemBar";
// 播放会话（命令/轮询/续播/音量倍速）与时间格式化都在 videoSession 里；
// 手势、键盘、HUD 各自独立成模块，本组件只保留舞台、控制栏、播放列表与全屏的视图状态。
import { SPEED_OPTIONS, fmt, useVideoSession } from "../utils/videoSession";
import { usePlaybackHud } from "../utils/playbackHud";
import { usePlaybackGestures, LONG_PRESS_MS } from "../utils/videoGestures";
import { usePlayerKeys } from "../utils/videoKeys";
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
const plList = ref(null);
const hole = reactive({ x: 0, y: 0, w: 0, h: 0 });
const playlistOpen = ref(false);
const chromeVisible = ref(true);
const fullscreen = ref(false);
// 进度拖动的落点；横滑手势也写这里，两者共用同一条预览链路。
const dragPos = ref(null);
const volumeOpen = ref(false);
const speedOpen = ref(false);
// 顶部提示气泡（错误、续播）与进度条悬停位置，都在本组件内闭环，不下沉到会话层。
const toast = ref(null);
const seekHover = ref(null);

let timer = null;
let idleTimer = null;
let chromeResizeTimer = null;
let resizeRaf = null;
let stageObserver = null;
let toastTimer = null;

const hud = usePlaybackHud();
const playbackHud = hud.playbackHud;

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
    // 暂停与播完都保持控制栏：用户下一步是点播放或换集，套用播放中的 3 秒规则
    // 会让画面变成一块找不到按钮的黑屏。
    if (state.value?.paused || endedPlayback.value) return;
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
  hud,
  pokeChrome,
  // 长按临时倍速期间，轮询到的真实倍速不覆盖显示值。
  isLongPressing: () => gestures.pressSpeed.active,
  speedSetting: () => settings.videoPlaybackSpeed,
  saveSpeedSetting: (speed) => settings.setVideoPlaybackSpeed(speed),
  onResumed: (position) =>
    showToast(`已从上回 ${fmt(position)} 续播`, {
      actionLabel: "从头播放",
      action: () => replayFromStart(),
      ttl: 9000,
    }),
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
  applyVolume,
  onVolumeInput,
  adjustVolume,
  toggleMute,
} = session;

/* ===== 顶部气泡：错误与续播共用 ===== */
// 会话层只说「该说什么」，这里统一决定「怎么显示」：错误不再挤进按钮行，
// 后端原文由 videoSession 的 reportFailure 打进控制台，界面只留能看懂的中文短句。
function showToast(text, { actionLabel = "", action = null, ttl = 4200 } = {}) {
  clearTimeout(toastTimer);
  toast.value = { text, actionLabel, action };
  if (ttl > 0) toastTimer = setTimeout(() => (toast.value = null), ttl);
}

function dismissToast() {
  clearTimeout(toastTimer);
  toast.value = null;
}

watch(error, (message) => {
  if (message) showToast(message);
});

/* ===== 结束态：单集播完给一个重播入口 ===== */
// 播放列表结束时由会话自动续下一集，这里排除掉它，避免结束卡片在续集前闪一下。
const endedPlayback = computed(() => {
  const s = state.value;
  if (!s || !s.duration || files.value.length > 1) return false;
  return !s.playing && !s.paused && s.position >= s.duration - 0.75;
});

const replayFromStart = async () => {
  dismissToast();
  const applied = await seekTo(0);
  if (applied != null) void saveNow();
};

/* ===== 进度条悬停时间气泡 ===== */
const seekTip = computed(() => {
  const percent = seekHover.value;
  const duration = state.value?.duration || 0;
  if (percent == null || duration <= 0) return null;
  const at = dragPos.value ?? (percent / 100) * duration;
  // 两端各留 6% 的余量：气泡贴着窗口边缘会被裁掉一半。
  return { left: Math.min(94, Math.max(6, percent)), time: fmt(at) };
});

const onSeekHover = (e) => {
  if (!state.value?.duration) return;
  const r = e.currentTarget?.getBoundingClientRect?.();
  if (!r?.width) return;
  seekHover.value = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
};

const clearSeekHover = () => {
  seekHover.value = null;
};

/* ===== 播放列表：打开时把当前集带进视野 ===== */
const bringActiveIntoView = () => {
  const row = plList.value?.querySelector(".pl-item.active");
  if (row) row.scrollIntoView({ block: "center", behavior: "instant" });
};

watch(index, () => {
  if (playlistOpen.value) nextTick(bringActiveIntoView);
});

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

/* ===== 单击语义：桌面切暂停、移动端切控制栏 ===== */
// 双击窗口内第二击被跳过时要撤销首击副作用：桌面连切两次暂停净效果为零，
// 只有按首击前记录的值还原，才等价于「第二击只执行双击动作」。
let tapPausedBefore = null;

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

// 倍速/音量浮层开着时，点击只收起浮层，不参与双击判定。
const consumeTap = () => {
  if (!speedOpen.value && !volumeOpen.value) return false;
  speedOpen.value = false;
  volumeOpen.value = false;
  pokeChrome();
  return true;
};

const commitBrightness = (value) => {
  invoke(vcmd("set_screen_brightness"), { brightness: value }).catch((e) => {
    console.error("[video] 亮度调节失败", e);
    error.value = "亮度调节失败";
  });
};

/* ===== 触屏手势（见 utils/videoGestures）===== */
// gestures 在 session 之后初始化：它依赖会话产出的 seekTo / applyVolume 等回调，
// 而 session 里的 isLongPressing 只在该回调执行时读 gestures，不构成循环依赖。
const gestures = usePlaybackGestures({
  isAndroid,
  stage,
  state,
  currentFile,
  dragPos,
  volume,
  playbackSpeed,
  error,
  hud,
  seekTo,
  saveNow,
  invokeSpeed,
  applyVolume,
  commitBrightness,
  consumeTap,
  applyTap: applyStageTap,
  undoTap: undoStageTap,
  resetTapRecord: () => {
    tapPausedBefore = null;
  },
  onDoubleTap: (ratio) => {
    if (isAndroid.value) {
      // 双击分三段：左 1/3 后退、右 1/3 前进、中间暂停。
      if (ratio < 1 / 3) seekBy(-settings.videoSeekSeconds);
      else if (ratio > 2 / 3) seekBy(settings.videoSeekSeconds);
      else togglePause();
      pokeChrome();
      return;
    }
    toggleFullscreen();
  },
});

const {
  onStageTouchStart,
  onStageTouchMove,
  onStageTouchEnd,
  onStageTouchCancel,
  onStageClick,
  onStageDblClick,
} = gestures;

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

// 舞台尺寸变化要同步给原生播放器窗口；用 rAF 合并 resize/布局抖动。
function onResize() {
  if (resizeRaf != null) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    syncHole();
    if (!currentFile.value) return;
    invoke(vcmd("set_bounds"), { id: 0, ...rect() }).catch((e) => {
      console.error("[video] 画面尺寸同步失败", e);
      error.value = "画面尺寸同步失败";
    });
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
  // 面板刚展开时列表还没有可视高度，滚动要在这一帧之后做。
  if (playlistOpen.value) bringActiveIntoView();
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

/* ===== 键盘快捷键（见 utils/videoKeys）===== */
const keys = usePlayerKeys({
  seekSeconds: () => settings.videoSeekSeconds,
  togglePause,
  seekBy,
  adjustVolume,
  toggleMute,
  prev,
  next,
  toggleFullscreen,
  closePanels: () => {
    if (!playlistOpen.value && !volumeOpen.value && !speedOpen.value) return false;
    playlistOpen.value = false;
    volumeOpen.value = false;
    speedOpen.value = false;
    pokeChrome();
    setTimeout(onResize, 380);
    return true;
  },
  beginPressSpeed: gestures.beginPressSpeed,
  endPressSpeed: gestures.endPressSpeed,
  longPressMs: LONG_PRESS_MS,
});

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
  window.addEventListener("keydown", keys.onKey);
  window.addEventListener("keyup", keys.onKeyUp);
  window.addEventListener("blur", keys.onWindowBlur);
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
  clearTimeout(toastTimer);
  gestures.dispose();
  keys.dispose();
  hud.hide();
  stageObserver?.disconnect();
  if (resizeRaf != null) cancelAnimationFrame(resizeRaf);
  window.removeEventListener("resize", onResize);
  window.removeEventListener("mousemove", onPointerMove);
  window.removeEventListener("keydown", keys.onKey);
  window.removeEventListener("keyup", keys.onKeyUp);
  window.removeEventListener("blur", keys.onWindowBlur);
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

    <!-- 顶部气泡：错误与续播提示，替代原来挤在按钮行里的红字 -->
    <transition name="hud">
      <div v-if="toast" class="player-toast" role="status" @click="dismissToast">
        <span class="toast-text">{{ toast.text }}</span>
        <button v-if="toast.actionLabel" class="toast-action" @click.stop="toast.action?.()">
          {{ toast.actionLabel }}
        </button>
      </div>
    </transition>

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
      </div>
    </div>

    <!-- 结束态：单集播完给出口，播放列表仍由会话自动续集 -->
    <transition name="hud">
      <div v-if="endedPlayback" class="end-card" @click.stop>
        <span class="end-title">播放结束</span>
        <div class="end-actions">
          <button class="end-btn" @click="replayFromStart">重播</button>
          <button class="end-btn" @click="goBack">返回列表</button>
        </div>
      </div>
    </transition>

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
          <div class="seek-wrap">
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
              @pointerdown="onSeekHover"
              @pointermove="onSeekHover"
              @pointerleave="clearSeekHover"
              @pointerup="commitSeek"
              @keyup="commitSeek"
            />
            <span v-if="seekTip" class="seek-tip mono" :style="{ left: seekTip.left + '%' }" aria-hidden="true">
              {{ seekTip.time }}
            </span>
          </div>
          <span class="seek-time mono dur">{{ state ? fmt(state.duration) : "--:--" }}</span>
        </div>

        <div class="bar-side">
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
              <button
                class="volume-mute"
                :title="volume === 0 ? '取消静音' : '静音'"
                @click="toggleMute"
              >
                <Icon :id="volumeIcon" :size="16" />
              </button>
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
              <span class="volume-num mono">{{ volume }}</span>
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
      <ul ref="plList" class="pl-list">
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
          <span v-if="f.position > 5 && i !== index" class="pl-watch mono">{{ fmt(f.position) }}</span>
          <Icon v-if="i === index" id="play" :size="13" class="pl-play" />
        </li>
      </ul>
    </aside>
  </div>
</template>

<style scoped lang="scss" src="./VideoPlayer.scss"></style>
