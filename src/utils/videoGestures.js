// 播放页触屏手势与单击/双击仲裁：横滑进度、左半屏亮度、右半屏音量、
// 长按临时倍速，以及「手势后抑制误触」「双击窗口内跳过第二击」两条抑制规则。
//
// 从 VideoPlayer.vue 抽出：临时倍速有两个入口（触屏长按 / 键盘按住右方向键），
// 两条路径共用同一对 begin/end，散在 SFC 里时改动档位规则要同时摸两处。
// 本模块不碰播放状态和窗口命令，全部经注入的 api 回调。
import { reactive, ref } from "vue";
import { fmt } from "./videoSession";

const TOUCH_MOVE_THRESHOLD = 12;
// 方向判定要求主轴位移达到副轴的 1.2 倍：斜着滑不会一上来就抖动换向。
const TOUCH_DIRECTION_RATIO = 1.2;
// 长按阈值取国内播放器实测区间（B 站约 300ms、华为 UX 标准 400-650ms）的偏快档，
// 按住触发倍速时不会先愣一下。键盘「按住右方向键」用同一个阈值。
export const LONG_PRESS_MS = 350;
// 双击判定窗口：首击立即生效，窗口内的第二击交给 dblclick 合并处理。
const DOUBLE_TAP_MS = 300;
const BRIGHTNESS_DEBOUNCE_MS = 40;

/**
 * @param isAndroid       getter，是否移动端（触屏手势只在移动端接管）
 * @param stage           舞台元素 ref
 * @param state           getter，播放器状态（position / duration / paused）
 * @param currentFile     getter，当前文件（未载入时手势不生效）
 * @param dragPos         进度拖动中的落点（set 即预览，null 即结束预览）
 * @param volume          getter，当前音量
 * @param playbackSpeed   getter，当前倍速
 * @param error           写入错误文案的 ref
 * @param hud             { show, hide } 播放 HUD
 * @param seekTo          跳转
 * @param saveNow         立即落盘进度
 * @param invokeSpeed     应用倍速（返回实际生效值）
 * @param applyVolume     应用音量（与滑杆共用 HUD）
 * @param commitBrightness 落盘屏幕亮度（页面侧做平台命令映射）
 * @param consumeTap      浮层/弹层吃掉本次点击，返回是否已消费
 * @param applyTap        单击生效（桌面切暂停 / 移动端切控制栏）
 * @param undoTap         撤销首击副作用（页面侧记录首击前的暂停态）
 * @param resetTapRecord  清页面侧的首击快照
 * @param onDoubleTap     双击动作，参数为触点在舞台内的横向比例
 */
export const usePlaybackGestures = ({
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
  applyTap,
  undoTap,
  resetTapRecord,
  onDoubleTap,
}) => {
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

  let brightnessTimer = null;
  // 手势后短暂抑制合成 click/dblclick，避免滑动/长按结束时误触控制栏。
  let gestureSuppressUntil = 0;
  // 双击判定：首击已生效时的时刻；secondTapSuppressed 标记第二击被跳过、需要撤销首击。
  let lastTapAt = 0;
  let secondTapSuppressed = false;

  const showPlaybackHud = hud.show;
  const hidePlaybackHud = hud.hide;

  const resetTapState = () => {
    lastTapAt = 0;
    secondTapSuppressed = false;
    resetTapRecord();
  };

  const pushBrightness = () => {
    clearTimeout(brightnessTimer);
    brightnessTimer = setTimeout(() => {
      commitBrightness(brightness.value);
    }, BRIGHTNESS_DEBOUNCE_MS);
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
        // 横扫全程覆盖的时长随片长变化，但限制在 15s-120s：短视频不会一滑到底，
        // 长片也不会慢到看不出位移。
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

    // 纵向：以屏幕高度为基准换算 0-100 的百分比，1/5 屏 ≈ 40 点。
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

  const onStageClick = (e) => {
    if (gestureSuppressed()) return;
    const tag = (e.target?.tagName || "").toLowerCase();
    if (
      tag === "button" ||
      tag === "input" ||
      tag === "a" ||
      e.target?.closest?.(".playlist, .speed-wrap, .volume-wrap")
    ) return;
    if (consumeTap()) return;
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
    applyTap();
  };

  const onStageDblClick = (e) => {
    if (gestureSuppressed()) return;
    // 仅当第二击被跳过时才需要抵消首击：慢速双击两击都已生效，净效果已归零。
    // 先撤销再清状态：撤销依赖页面侧记录的首击前暂停态。
    if (secondTapSuppressed) undoTap();
    resetTapState();
    const r = stage.value?.getBoundingClientRect();
    const ratio = r?.width ? (e.clientX - r.left) / r.width : 0.5;
    onDoubleTap(ratio);
  };

  // 拖动预览的位移落点由页面持有（进度条跟着预览值走），这里只负责写 ref。
  const dispose = () => {
    clearTimeout(brightnessTimer);
    clearLongPressTimer();
    resetTapState();
    gesture.active = false;
    gesture.longPressActive = false;
  };

  return {
    pressSpeed,
    onStageTouchStart,
    onStageTouchMove,
    onStageTouchEnd,
    onStageTouchCancel,
    onStageClick,
    onStageDblClick,
    beginPressSpeed,
    endPressSpeed,
    dispose,
  };
};
