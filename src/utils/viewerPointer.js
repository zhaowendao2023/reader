// 看图页的指针层：单指跟手翻页、放大后拖动平移、双指捏合缩放，
// 以及单击/双击仲裁（单击延迟到双击窗口结束后才切悬浮栏）。
//
// 从 MediaViewer.vue 抽出：手势只读写「位移/缩放/平移」这几个 ref 和几何约束，
// 翻页编排（预置邻层、提交翻页、回弹）仍是页面的事。两层分开后，调手感只改阈值，
// 调翻页动画只改编排。

// 跟手翻页的判定阈值：位移、快速轻扫的最小位移与速度、慢拖上限。
const SLIDE_SWIPE = 56; // 触发翻页的位移阈值（px）
const SLIDE_FLICK = 24; // 快速轻扫的最小位移（px）
const SLIDE_VELOCITY = 0.5; // 快速轻扫的速度阈值（px/ms）
const SLOW_GESTURE_MS = 900; // 超过此时长的慢拖不判翻页
// 双击判定窗口（ms）与两次点击的落点容差（px）。
const DBL_WINDOW = 300;
const DBL_POS_TOLERANCE = 12;
// 位移超过该值才算「有实际位移的手势」（用于抑制遗留 click）。
const MOVE_EPS = 6;
// 双击放大的目标倍数：fit 尺寸之上 2.5×，再双击回到适应尺寸。
const ZOOM_BOOST = 2.5;

/**
 * @param zoom / panX / panY / slideX / slideDir / dragging / animating  视图 ref（直接读写）
 * @param imagesCount  getter，图包内图片数（小于 2 时不跟手翻页）
 * @param clampPan / setZoom / resetZoom  几何约束与缩放写入（页面侧）
 * @param loadNeighbor 预置某方向的邻层，返回是否就位
 * @param completeSwipe / rebound         跟手结算：放行翻页 / 回弹
 * @param toggleChrome 切换悬浮栏
 */
export const useViewerPointer = ({
  zoom,
  panX,
  panY,
  slideX,
  slideDir,
  dragging,
  animating,
  imagesCount,
  clampPan,
  setZoom,
  resetZoom,
  loadNeighbor,
  completeSwipe,
  rebound,
  toggleChrome,
}) => {
  // 手势状态：单指跟手翻页（未放大）/ 拖动平移（放大后）+ 双指捏合缩放；单击仅用于双击检测
  let swipeStart = null;
  const pointers = new Map();
  let pinchStart = null;
  let suppressClick = false;
  let gestureMoved = false; // 本次单指手势是否产生实际位移（滑动/平移）
  // 本次手势已为哪个方向预置过邻层：拖动中每帧都调 loadNeighbor 会互相作废（临时文件的
  // 读取还没返回就被下一次请求挤掉），所以同一手势同一方向只发起一次。
  let dragNeighborDir = 0;
  let panStartX = 0;
  let panStartY = 0;
  // 双击判定：不依赖原生 dblclick（部分环境/触摸不触发该事件），由两次 click 时序手动判定。
  let lastClick = null; // { t, x, y }

  const pointerDist = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  // 跟手位移合批：pointermove 可达 120Hz，用 rAF 把每帧最多一次响应式写入。
  // 拖动期间只改 transform，不触发 layout。
  let dragRaf = 0;
  let dragTarget = null;

  const flushDrag = () => {
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    if (dragTarget !== null) {
      slideX.value = dragTarget;
      dragTarget = null;
    }
  };

  const queueDrag = (x) => {
    dragTarget = x;
    if (dragRaf) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (dragTarget !== null) {
        slideX.value = dragTarget;
        dragTarget = null;
      }
    });
  };

  const suppressClickSoon = () => {
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 400);
  };

  const onStagePointerDown = (e) => {
    if (e.target.closest?.("button")) {
      swipeStart = null; // 从箭头按钮上起手的手势交给按钮本身
      return;
    }
    // 捕获指针：拖出舞台再松手也能收到 pointerup
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* 指针已失效时忽略 */
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      // 第二指按下：放弃跟手翻页回中，捏合优先
      pinchStart = { dist: pointerDist(), zoom: zoom.value };
      swipeStart = null;
      gestureMoved = false;
      flushDrag();
      dragging.value = false;
      slideX.value = 0;
    } else if (pointers.size === 1) {
      swipeStart = { x: e.clientX, y: e.clientY, t: Date.now() };
      panStartX = panX.value;
      panStartY = panY.value;
      gestureMoved = false;
      dragNeighborDir = 0;
      dragging.value = false;
    }
  };

  const onStagePointerMove = (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    // 双指捏合：按起始距离比缩放（围绕舞台中心）
    if (pointers.size === 2 && pinchStart && pinchStart.dist > 0) {
      setZoom(pinchStart.zoom * (pointerDist() / pinchStart.dist));
      return;
    }
    if (pointers.size !== 1 || !swipeStart) return;
    const dx = e.clientX - swipeStart.x;
    const dy = e.clientY - swipeStart.y;
    if (Math.abs(dx) > MOVE_EPS || Math.abs(dy) > MOVE_EPS) gestureMoved = true;
    // 放大态：拖动 = 平移画面（保持原行为，不翻页）
    if (zoom.value > 1) {
      if (gestureMoved) {
        panX.value = panStartX + dx;
        panY.value = panStartY + dy;
        clampPan();
      }
      return;
    }
    // 适应态：单指水平拖动 = 跟手翻页预览，竖向手势不接管
    if (!gestureMoved || imagesCount() < 2 || animating.value) return;
    if (Math.abs(dx) <= Math.abs(dy)) return;
    const dir = dx < 0 ? 1 : -1;
    dragging.value = true;
    if (dir !== dragNeighborDir) {
      dragNeighborDir = dir;
      slideDir.value = dir;
      void loadNeighbor(dir); // 立即预置该方向的邻层，命中缓存时同帧就位
    }
    queueDrag(dx);
  };

  // 松手结算：位移或速度够就放行翻页，否则回弹。
  const finishDrag = (e) => {
    flushDrag();
    const dx = slideX.value;
    const dy = e.clientY - swipeStart.y;
    const dt = Date.now() - swipeStart.t;
    const speed = Math.abs(dx) / Math.max(dt, 1);
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const pass =
      horizontal &&
      dt <= SLOW_GESTURE_MS &&
      (Math.abs(dx) >= SLIDE_SWIPE || (Math.abs(dx) >= SLIDE_FLICK && speed >= SLIDE_VELOCITY));
    if (pass) {
      suppressClickSoon();
      void completeSwipe(dx < 0 ? 1 : -1);
    } else {
      void rebound();
    }
  };

  const onStagePointerUp = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      if (!pinchStart && swipeStart) {
        if (zoom.value > 1) {
          // 放大态：本次手势是平移（或轻点）；有位移则抑制后续 click
          if (gestureMoved) suppressClickSoon();
        } else if (dragging.value) {
          finishDrag(e);
        }
      }
      pinchStart = null;
      swipeStart = null;
      gestureMoved = false;
    } else if (pointers.size === 1 && pinchStart) {
      // 捏合中一根手指抬起：本次捏合结束，剩余手指不再触发翻页/平移起点重置
      pinchStart = null;
      swipeStart = null;
      gestureMoved = false;
      suppressClickSoon();
    }
  };

  const onStagePointerCancel = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      pinchStart = null;
      swipeStart = null;
      gestureMoved = false;
      flushDrag();
      if (dragging.value) void rebound();
    }
  };

  // 双击：zoom=1 时放大到 2.5 倍，否则回到适应尺寸（围绕舞台中心）
  const applyDoubleClick = () => {
    if (zoom.value === 1) setZoom(ZOOM_BOOST);
    else resetZoom();
  };

  // 画面单击不翻页：仅用于双击检测（滑动/捏合后的遗留 click 被 suppressClick 抑制）
  const onStageClick = (e) => {
    if (e.target.closest?.("button")) return;
    if (suppressClick) {
      suppressClick = false;
      lastClick = null;
      return;
    }
    const now = Date.now();
    const x = e.clientX;
    const y = e.clientY;
    if (
      lastClick &&
      now - lastClick.t <= DBL_WINDOW &&
      Math.abs(x - lastClick.x) <= DBL_POS_TOLERANCE &&
      Math.abs(y - lastClick.y) <= DBL_POS_TOLERANCE
    ) {
      lastClick = null;
      applyDoubleClick();
      return;
    }
    lastClick = { t: now, x, y };
    // 延迟到双击窗口结束后判定为"单击"：命中双击则本次不切换悬浮栏
    setTimeout(() => {
      if (lastClick && now === lastClick.t) {
        lastClick = null;
        toggleChrome();
      }
    }, DBL_WINDOW + 30);
  };

  const dispose = () => {
    if (dragRaf) cancelAnimationFrame(dragRaf);
    dragRaf = 0;
    dragTarget = null;
    pointers.clear();
    pinchStart = null;
    swipeStart = null;
    lastClick = null;
  };

  return {
    onStagePointerDown,
    onStagePointerMove,
    onStagePointerUp,
    onStagePointerCancel,
    onStageClick,
    dispose,
  };
};
