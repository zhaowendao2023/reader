<script setup>
import { invoke } from "@tauri-apps/api/core";
import { readDir } from "@tauri-apps/plugin-fs";
import { useBooks } from "../store/loadBooks";
import { dirCache, mediaDirKey, canonKey } from "../store/browserCache";
import { IMAGE_EXTS, extOf, joinPath } from "../utils/media";
import { getProgress, setProgress, flushProgress } from "../utils/progress";
import { displayCacheHas } from "../utils/displayCache";
import { enterSystemUIImmersive, exitSystemUIImmersive } from "../utils/systemBar";
// 图片源（缓存/预取/缩放档位）与指针手势各自独立成模块；
// 本组件只保留翻页编排、几何约束、悬浮栏与生命周期。
import { useViewerImageSource } from "../utils/viewerImageSource";
import { useViewerPointer } from "../utils/viewerPointer";
import Icon from "./Icon.vue";

defineOptions({ name: "MediaViewer" });

const route = useRoute();
const router = useRouter();
const booksStore = useBooks();

// 移动端翻页靠滑动 + 底部 pill，画面上的侧边翻页箭头仅桌面端显示
const isAndroidViewer = computed(() => booksStore.platform === "android");

// ============ 翻页动效参数（真机手感可直接调这里）============
const PAGE_MS = 240; // 程序化翻页滑动时长
const REBOUND_MS = 200; // 跟手不足阈值时的回弹时长
const SLIDE_GAP = 48; // 邻层停在屏幕外多远处（px）
// 跟手判定的位移/速度阈值在 utils/viewerPointer 里，只有那一处。

const images = ref([]);
const index = ref(0);
const loading = ref(true);
const error = ref("");
const permissionMissing = ref(false);
const stageRef = ref(null);

// ============ 双图缓冲 ============
// 两个渲染层：当前层承接缩放/平移，邻层预置相邻图并停在屏幕外。
// 翻页只交换 curLayer（谁是当前层），不搬内容、不换 src —— 元素与 URL 都不重建，
// 因此翻页不会重新解码或闪烁。每层记自己的原始尺寸，两层 fit 用同一公式独立计算。
const layers = ref([
  { id: 1, idx: -1, baseUrl: "", natW: 0, natH: 0 },
  { id: 2, idx: -1, baseUrl: "", natW: 0, natH: 0 },
]);
const curLayer = ref(0);
const cur = computed(() => layers.value[curLayer.value]);
const nxt = computed(() => layers.value[1 - curLayer.value]);
const slideX = ref(0); // 翻页水平位移：当前层 translateX，邻层取「偏移 - slideX」
const slideDir = ref(1); // 1 = 下一张在右侧，-1 = 上一张在左侧
const animating = ref(false); // 程序化滑动中（启用 transform 过渡）
const dragging = ref(false); // 单指水平跟手中
const animMs = ref(PAGE_MS);

// 显示尺寸模型：applyFit 按图片宽高 + 舞台尺寸算出 zoom=1（contain 完整显示）的基准
// 宽高；缩放始终围绕舞台中心，fitStyle 综合缩放实时生成内联样式（绝对定位居中）。
const baseW = ref(0); // zoom=1 时图片显示宽（px）
const baseH = ref(0);
const stageW = ref(0);
const stageH = ref(0);
// 缩放：zoom=1 即最长边适应；双击 / Ctrl+滚轮 / 双指捏合调整。
// 放大后画面可能超出视口：单指/鼠标拖动平移（panX/panY 为相对居中位置的偏移）。
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 8;

// 动效样式：只在过渡/跟手期间挂 transition 与 will-change；
// 平时不提升合成层，避免两张原图长期占着 GPU 图层。
const motionStyle = computed(() => {
  if (animating.value) {
    return { transition: `transform ${animMs.value}ms var(--ease-out)`, willChange: "transform" };
  }
  if (dragging.value) return { willChange: "transform" };
  return null;
});

const fitStyle = computed(() => {
  if (!baseW.value || !baseH.value) return null;
  const w = baseW.value * zoom.value;
  const h = baseH.value * zoom.value;
  return {
    position: "absolute",
    left: `${(stageW.value - w) / 2 + panX.value}px`,
    top: `${(stageH.value - h) / 2 + panY.value}px`,
    width: `${w}px`,
    height: `${h}px`,
    maxWidth: "none",
    maxHeight: "none",
    objectFit: "contain",
    transform: `translateX(${slideX.value}px)`,
  };
});

// 邻层尺寸：与当前层同一 fit 公式（zoom=1 的 contain），只依赖它自己的原始尺寸。
// 邻层不参与缩放，所以拖动期只改 transform，不触发布局。
const nvFit = computed(() => {
  const l = nxt.value;
  if (!l.baseUrl || !l.natW || !l.natH) return null;
  if (stageW.value <= 0 || stageH.value <= 0) return null;
  const s = Math.min(stageW.value / l.natW, stageH.value / l.natH);
  return { w: l.natW * s, h: l.natH * s };
});

const nvStyle = computed(() => {
  const f = nvFit.value;
  if (!f) return null;
  return {
    position: "absolute",
    left: `${(stageW.value - f.w) / 2}px`,
    top: `${(stageH.value - f.h) / 2}px`,
    width: `${f.w}px`,
    height: `${f.h}px`,
    maxWidth: "none",
    maxHeight: "none",
    objectFit: "contain",
    // 静止时停在屏幕外；slideX 拉到 -(stageW + SLIDE_GAP) 时正好滑到 0。
    transform: `translateX(${slideDir.value * (stageW.value + SLIDE_GAP) + slideX.value}px)`,
  };
});

let lastNatural = null; // { w, h }，供窗口 resize 时重新铺满
let alive = true;
// 翻页竞态防护：连续快速滑动时，只应用最后一次加载的结果
let loadSeq = 0;
let neighborSeq = 0;
let pageTimer = null;

// ============ 原图直显 ============
// displayCache 直接缓存「原图」blob URL，不做任何下采样/重编码：
// <img> 会按显示尺寸降采样解码，放大时用 blob URL 的 fragment 变体强制按新尺寸
// 重解码 → 即时清晰，无需 worker 重采样。
const imageSource = useViewerImageSource({ layers, curLayer, images, index, zoom });
const url = computed(() => imageSource.urlFor(cur.value.baseUrl));
const getDisplay = imageSource.getDisplay;
const prefetchNext = imageSource.prefetchNext;
const releaseLayer = imageSource.releaseLayer;
const syncDisplayed = imageSource.syncDisplayed;
const markFlip = imageSource.markFlip;

// 舞台内容态：有图优先，其余按加载/权限/错误/空依次回落。
// 拆成单值是因为现在有两层 <img>，v-if/v-else-if 链不能跨元素。
const stageState = computed(() => {
  if (url.value) return "image";
  if (loading.value) return "loading";
  if (permissionMissing.value) return "permission";
  if (error.value) return "error";
  return "empty";
});

const fileName = computed(() => {
  const p = images.value[index.value]?.path || route.query.path || route.query.name || "";
  return String(p).split(/[\\/]/).pop() || "图包";
});

// 直接就位（无滑动）：首图、初始化恢复进度、以及无法定位尺寸时的降级路径。
const setCurrent = async (path, imgIdx) => {
  const seq = ++loadSeq;
  // 首图：无旧图可展示，显示加载态；其余情况旧图保持到新图位图就绪再替换。
  const first = !cur.value.baseUrl;
  if (first) loading.value = true;
  error.value = "";
  try {
    const display = await getDisplay(path);
    // 期间又翻页了：丢弃这次过期结果（仍在缓存中的 URL 交给缓存，gif/被淘汰的才释放）
    if (!alive || seq !== loadSeq) {
      if (!displayCacheHas(display.url)) URL.revokeObjectURL(display.url);
      return;
    }
    const l = cur.value;
    // 释放上一张：仍被缓存（回看可复用）的保留；gif/被淘汰的由我们释放
    if (l.baseUrl && l.baseUrl !== display.url && !displayCacheHas(l.baseUrl)) {
      URL.revokeObjectURL(l.baseUrl);
    }
    l.baseUrl = display.url;
    l.idx = imgIdx;
    l.natW = display.dims?.w || 0;
    l.natH = display.dims?.h || 0;
    imageSource.resetZoomBand(); // 回到适应尺寸（zoom 已复位 1），用基础 URL
    slideX.value = 0;
    slideDir.value = 1;
    animating.value = false;
    // 尺寸来自图片头部解析（1ms，不解码）；applyFit 与换 src 在同一同步块，
    // Vue 同帧应用 → 元素尺寸和新图同时就位，无「旧图套新尺寸」的跳变。
    if (display.dims) {
      lastNatural = { w: display.dims.w, h: display.dims.h };
      applyFit();
    } else {
      lastNatural = null;
      baseW.value = 0;
      baseH.value = 0;
    }
    syncDisplayed();
  } catch (e) {
    if (alive && seq === loadSeq) error.value = String(e);
  } finally {
    if (alive && seq === loadSeq) {
      if (first) loading.value = false;
      // 当前图已就绪，后台预取后续图（翻页命中缓存秒开）
      prefetchNext();
    }
  }
};

// 预置邻层：把 dir 方向那张读进「非当前层」，停在屏幕外等翻页。
const loadNeighbor = async (dir) => {
  const total = images.value.length;
  if (total < 2) return false;
  const slot = layers.value[1 - curLayer.value];
  const target = (index.value + dir + total) % total;
  if (slot.idx === target && slot.baseUrl) return true;
  const seq = ++neighborSeq;
  const baseCur = curLayer.value;
  const path = images.value[target]?.path;
  if (!path) return false;
  try {
    const d = await getDisplay(path);
    // 加载期间翻页了（当前层变了）或有更新的邻层请求：丢弃本次结果
    if (!alive || seq !== neighborSeq || curLayer.value !== baseCur) {
      if (!displayCacheHas(d.url)) URL.revokeObjectURL(d.url);
      return false;
    }
    if (slot.baseUrl && slot.baseUrl !== d.url && !displayCacheHas(slot.baseUrl)) {
      URL.revokeObjectURL(slot.baseUrl);
    }
    slot.baseUrl = d.url;
    slot.idx = target;
    slot.natW = d.dims?.w || 0;
    slot.natH = d.dims?.h || 0;
    syncDisplayed();
    return true;
  } catch {
    return false;
  }
};

// 翻页收尾：交换「谁是当前层」。两层的 URL 与 DOM 都不搬动，
// 交换瞬间几何等价（zoom=1、pan=0、slideX=0），因此不会闪也不会重新解码。
const commitFlip = () => {
  clearTimeout(pageTimer);
  pageTimer = null;
  const from = layers.value[curLayer.value];
  curLayer.value = 1 - curLayer.value;
  const to = layers.value[curLayer.value];
  index.value = to.idx;
  lastNatural = { w: to.natW, h: to.natH };
  slideX.value = 0;
  animating.value = false;
  imageSource.resetZoomBand();
  applyFit();
  releaseLayer(from);
  syncDisplayed();
  prefetchNext();
  savePackPosition();
};

// 等一帧真正绘制。transition 需要有「已在屏幕上生效的起始值」：
// 只等 nextTick 时 DOM 已改但还没绘制，浏览器会把「邻层首次出现」和「目标 transform」
// 算进同一帧，结果邻层直接瞬移到位、只剩当前层在滑。
const nextPaint = async () => {
  await nextTick();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
};

// 回弹：位移没到阈值，滑回原位。
const rebound = async () => {
  dragging.value = false;
  animMs.value = REBOUND_MS;
  animating.value = true;
  await nextTick(); // 让 transition 先挂上，起点才是当前跟手位置
  slideX.value = 0;
  pageTimer = setTimeout(() => {
    pageTimer = null;
    animating.value = false;
  }, REBOUND_MS);
};

// 完成一次跟手翻页：从当前跟手位置继续滑到邻层就位。
const completeSwipe = async (dir) => {
  dragging.value = false;
  if (!nxt.value.baseUrl || slideDir.value !== dir) {
    const ok = await loadNeighbor(dir);
    if (!alive) return;
    if (!ok || !nvFit.value) {
      // 邻图读不到或尺寸未知：不硬切，回弹更诚实
      await rebound();
      return;
    }
    slideDir.value = dir;
  }
  markFlip();
  animMs.value = PAGE_MS;
  animating.value = true;
  await nextPaint();
  slideX.value = -dir * (stageW.value + SLIDE_GAP);
  pageTimer = setTimeout(commitFlip, PAGE_MS);
};

// 程序化翻页（按钮 / pill / 键盘）：走与跟手同一套滑动。
const flipTo = async (dir) => {
  if (animating.value || images.value.length < 2) return;
  const total = images.value.length;
  const target = (index.value + dir + total) % total;
  // 翻页统一从适应尺寸开始：交换前后两层的几何才等价（不闪）
  if (zoom.value !== 1) resetZoom();
  const ok = await loadNeighbor(dir);
  if (!alive) return;
  if (!ok || !nvFit.value) {
    // 尺寸未知 / 加载失败：退化为直接切换，不留中间态
    await jumpTo(target);
    return;
  }
  markFlip();
  slideDir.value = dir;
  slideX.value = 0;
  animMs.value = PAGE_MS;
  animating.value = true;
  await nextPaint();
  slideX.value = -dir * (stageW.value + SLIDE_GAP);
  pageTimer = setTimeout(commitFlip, PAGE_MS);
};

// 直接跳到第 target 张（无动画）。
const jumpTo = async (target) => {
  index.value = target;
  resetZoom();
  await setCurrent(images.value[target].path, target);
  savePackPosition();
};

// 图包模式才记进度（键 = 路由 id；单图无目录不记）。读到末尾由 getProgress 归零。
const packMode = computed(() => Boolean(route.query.dir));
const savePackPosition = () => {
  if (packMode.value && images.value.length > 1) {
    void setProgress(route.params.id, index.value);
  }
};

// 翻页入口：统一走 flipTo（滑动），不再瞬间替换。
const next = () => {
  pokeChrome();
  void flipTo(1);
};
const prev = () => {
  pokeChrome();
  void flipTo(-1);
};

const init = async () => {
  const single = route.query.path;
  const dir = route.query.dir;
  try {
    if (isAndroidViewer.value) {
      const ok = await invoke("check_all_files_access");
      permissionMissing.value = !ok;
      if (!ok) return;
    }
    if (typeof dir === "string" && dir) {
      // 复用模块级 dirCache：同一图包目录再次进入（返回再打开、重复路由）
      // 不再整目录 readDir；命名空间 key 与文件浏览器缓存互不覆盖。
      const ck = mediaDirKey(dir);
      let raw = dirCache.get(ck);
      if (!raw) {
        raw = await readDir(dir);
        dirCache.set(ck, raw);
      }
      const list = raw
        .filter((e) => e.isFile && IMAGE_EXTS.includes(extOf(e.name)))
        .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }))
        .map((e) => ({ name: e.name, path: joinPath(dir, e.name) }));
      images.value = list;
      let idx = 0;
      let singleHit = false;
      if (typeof single === "string" && single) {
        const found = list.findIndex((it) => canonKey(it.path) === canonKey(single));
        if (found >= 0) {
          idx = found;
          singleHit = true;
        }
      }
      if (!singleHit) {
        // 未指定具体图，或指定的 single 是目录/未命中（如从图包卡片打开整包）：
        // 从上次看到的图继续（读完自动归零，与漫画一致）
        const saved = await getProgress(route.params.id, list.length);
        if (saved > 0 && saved < list.length) idx = saved;
      }
      index.value = idx;
      if (list.length) {
        // 若定位到「继续看」页，立即写回一次，避免旧进度残留覆盖首次进入的 0
        savePackPosition();
        await setCurrent(list[idx].path, idx);
        return;
      }
    }
    if (typeof single === "string" && single) {
      await setCurrent(single, 0);
      return;
    }
    error.value = "缺少图片路径";
  } catch (e) {
    error.value = String(e);
  } finally {
    if (alive) loading.value = false;
  }
};

const openAllFilesSettings = async () => {
  try {
    await invoke("open_all_files_access_settings");
  } catch (e) {
    console.error("打开设置失败:", e);
  }
};

const retryPermission = () => init();

const onKey = (e) => {
  pokeChrome();
  if (e.key === "ArrowRight") {
    e.preventDefault();
    next();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    prev();
  } else if (e.key === "Escape") {
    goBack();
  }
};

const goBack = () => {
  if (window.history.length > 1) router.back();
  else router.push("/");
};

// 桌面端鼠标移动视为交互：只在栏已显示时延长停留，不用移动把栏唤出。
const onChromePointerMove = () => pokeChrome();

// 最长边适应：横图（宽>高）宽度撑满舞台、竖图/方图高度撑满舞台；
// 算出 zoom=1 时的基准宽高，缩放（围绕舞台中心）在此之上进行。
const applyFit = () => {
  const stage = stageRef.value;
  if (!stage || !lastNatural) return;
  const rect = stage.getBoundingClientRect();
  const sw = rect.width;
  const sh = rect.height;
  if (sw <= 0 || sh <= 0) return;
  stageW.value = sw;
  stageH.value = sh;
  // contain 适配：整图完整可见（等比缩放到两条边都不超出），而不是最长边顶满裁边。
  // 竖屏手机看竖图时若按高度顶满，宽度会超出视口被左右裁切（高度顶满的观感）；
  // contain 保证整张图完整显示，需要看细节再双击/捏合放大。
  const scale = Math.min(sw / lastNatural.w, sh / lastNatural.h);
  baseW.value = lastNatural.w * scale;
  baseH.value = lastNatural.h * scale;
  clampPan();
};

const onImgLoad = (e) => {
  const img = e.currentTarget;
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  // 预解码路径已按已知尺寸铺满；此处理论上幂等（同尺寸），作为解码失败时的兜底
  lastNatural = { w: img.naturalWidth, h: img.naturalHeight };
  applyFit();
};

// ============ 缩放（双击 / Ctrl+滚轮 / 双指捏合）与平移（放大后拖动）============
// 缩放围绕舞台中心；放大后画面可能超出视口，单指/鼠标拖动平移查看其余部分。
const clampPan = () => {
  const w = baseW.value * zoom.value;
  const h = baseH.value * zoom.value;
  // 该轴未溢出时锁定居中；溢出时允许在 [居中-溢出/2, 居中+溢出/2] 内平移，
  // 保证画面始终覆盖视口、不露出空白边缘。
  if (w <= stageW.value) panX.value = 0;
  else panX.value = Math.min((w - stageW.value) / 2, Math.max((stageW.value - w) / 2, panX.value));
  if (h <= stageH.value) panY.value = 0;
  else panY.value = Math.min((h - stageH.value) / 2, Math.max((stageH.value - h) / 2, panY.value));
};

const setZoom = (z) => {
  zoom.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  clampPan();
};
const resetZoom = () => {
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
};

// 悬浮栏显隐：进入时先展示 1.8s，随后淡出；最后一次交互后 3s 自动隐藏。
// 单击画面切换显示/消失；隐藏态保留左上角幽灵返回，退出永远可发现。
// 与双击放大并存：单击有延迟判定，若命中双击窗口则不再切换悬浮栏。
const CHROME_INTRO_MS = 1800;
const CHROME_IDLE_MS = 3000;
const showChrome = ref(false);
let chromeTimer = null;

const clearChromeTimer = () => {
  if (chromeTimer) {
    clearTimeout(chromeTimer);
    chromeTimer = null;
  }
};

const armChromeTimer = (ms) => {
  clearChromeTimer();
  chromeTimer = setTimeout(() => {
    chromeTimer = null;
    showChrome.value = false;
  }, ms);
};

// 栏已显示时刷新自动隐藏计时；隐藏态不因滑动/按键被动弹出。
const pokeChrome = () => {
  if (showChrome.value) armChromeTimer(CHROME_IDLE_MS);
};

const hideChrome = () => {
  clearChromeTimer();
  showChrome.value = false;
};

const toggleChrome = () => {
  if (showChrome.value) {
    hideChrome();
    return;
  }
  showChrome.value = true;
  armChromeTimer(CHROME_IDLE_MS);
};

// Ctrl+滚轮缩放（非被动监听，见 onMounted；Chrome 轨迹板双指捏合也走此事件）
const onStageWheel = (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const factor = Math.pow(1.15, -Math.sign(e.deltaY || 0));
  setZoom(zoom.value * factor);
};

// ============ 指针手势（见 utils/viewerPointer）============
const pointer = useViewerPointer({
  zoom,
  panX,
  panY,
  slideX,
  slideDir,
  dragging,
  animating,
  imagesCount: () => images.value.length,
  clampPan,
  setZoom,
  resetZoom,
  loadNeighbor,
  completeSwipe,
  rebound,
  toggleChrome,
});

const {
  onStagePointerDown,
  onStagePointerMove,
  onStagePointerUp,
  onStagePointerCancel,
  onStageClick,
} = pointer;

onMounted(async () => {
  alive = true;
  enterSystemUIImmersive();
  // 进入页面先展示完整栏与底部翻页条，1.8s 后淡出只剩幽灵返回。
  showChrome.value = true;
  armChromeTimer(CHROME_INTRO_MS);
  await init();
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", applyFit);
  window.addEventListener("mousemove", onChromePointerMove, { passive: true });
  // Ctrl+滚轮缩放需要 preventDefault（非被动），用命令式监听
  stageRef.value?.addEventListener("wheel", onStageWheel, { passive: false });
});

onUnmounted(() => {
  alive = false;
  imageSource.dispose();
  pointer.dispose();
  clearTimeout(pageTimer);
  clearChromeTimer();
  exitSystemUIImmersive();
  // 保存当前看图位置（防抖定时器可能还没触发写盘）
  savePackPosition();
  void flushProgress();
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", applyFit);
  window.removeEventListener("mousemove", onChromePointerMove);
  stageRef.value?.removeEventListener("wheel", onStageWheel);
  // 释放两层自持的 URL（gif/被淘汰的）；缓存内（回看可复用）的交给 displayCache
  for (const l of layers.value) releaseLayer(l);
  syncDisplayed();
});
</script>


<template>
  <div class="media-page" :class="{ 'show-chrome': showChrome }">
    <span class="ghost-word">图</span>

    <header class="top-chrome" data-tauri-drag-region>
      <button class="circle-btn" title="返回" @click="goBack">
        <Icon id="arrow-left" :size="18" />
      </button>
      <div class="head-titles" data-tauri-drag-region>
        <div class="kicker">02 / IMAGE · 图包放映</div>
        <h1 class="head-title" data-tauri-drag-region>{{ fileName }}</h1>
      </div>
      <div class="top-drag" data-tauri-drag-region></div>
      <div v-if="images.length" class="head-meta mono">
        {{ String(index + 1).padStart(2, "0") }} / {{ String(images.length).padStart(2, "0") }}
      </div>
    </header>

    <!-- 隐藏态幽灵返回：无卡片、无投影，保证随时可退出 -->
    <button class="ghost-back" title="返回" @click="goBack">
      <Icon id="arrow-left" :size="20" />
    </button>

    <div
      ref="stageRef"
      class="stage"
      :class="{ zoomed: zoom > 1, dragging }"
      @click="onStageClick"
      @pointerdown="onStagePointerDown"
      @pointermove="onStagePointerMove"
      @pointerup="onStagePointerUp"
      @pointercancel="onStagePointerCancel"
    >
      <!-- 邻层：预置相邻图并停在屏幕外，翻页时滑入。两层都用层 id 作 key，
           交换 curLayer 时元素被复用而不是重建 —— 不重新解码，也就不会闪。 -->
      <img
        v-if="nxt.baseUrl"
        :key="nxt.id"
        :src="nxt.baseUrl"
        class="media-img"
        :style="[nvStyle, motionStyle]"
        alt=""
        draggable="false"
      />
      <img
        v-if="url"
        :key="cur.id"
        :src="url"
        class="media-img"
        :style="[fitStyle, motionStyle]"
        alt=""
        draggable="false"
        @load="onImgLoad"
      />
      <div v-if="stageState === 'loading'" class="stage-note">
        <Icon id="loader-circle" :size="22" class="spin" />
        <span>正在载入图包</span>
      </div>
      <div v-else-if="stageState === 'permission'" class="stage-note permission-note">
        <Icon id="scan" :size="40" />
        <strong>需要开启所有文件访问权限</strong>
        <span>开启后才能读取影视图集中的原图</span>
        <div class="permission-actions">
          <button class="permission-btn primary" @click.stop="openAllFilesSettings">去开启</button>
          <button class="permission-btn" @click.stop="retryPermission">我已开启，继续</button>
        </div>
      </div>
      <div v-else-if="stageState === 'error'" class="stage-note">{{ error }}</div>
      <div v-else-if="stageState === 'empty'" class="stage-note">没有可显示的图片</div>

      <button v-if="images.length > 1 && !isAndroidViewer" class="side-arrow side-arrow--prev" title="上一张" @click.stop="prev">
        <Icon id="chevron-left" :size="20" />
      </button>
      <button v-if="images.length > 1 && !isAndroidViewer" class="side-arrow side-arrow--next" title="下一张" @click.stop="next">
        <Icon id="chevron-right" :size="20" />
      </button>
    </div>

    <footer class="bottom-chrome">
      <div class="pill">
        <button class="pill-btn" :disabled="images.length < 2" title="上一张" @click="prev">
          <Icon id="chevron-left" :size="17" />
        </button>
        <span class="pill-divider"></span>
        <div class="pill-center">
          <span class="pill-label mono">IMAGE PACK</span>
          <span class="pill-count mono">
            {{ images.length ? `${String(index + 1).padStart(2, "0")} / ${String(images.length).padStart(2, "0")}` : "-- / --" }}
          </span>
        </div>
        <span class="pill-divider"></span>
        <button class="pill-btn" :disabled="images.length < 2" title="下一张" @click="next">
          <Icon id="chevron-right" :size="17" />
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped lang="scss" src="./MediaViewer.scss"></style>
