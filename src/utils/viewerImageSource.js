// 看图页的图片源层：原图 blob URL 的取用与缓存登记、邻图预取、缩放档位重解码。
//
// 从 MediaViewer.vue 抽出：这一层只跟 displayCache 打交道，不碰布局和手势。
// 留在 SFC 里时「放大后为什么不清」「快速连翻为什么空白」这类问题的解释
// 会被夹在手势状态机中间；拆出来后缓存策略和翻页动效可以各自演进。
import { ref, watch } from "vue";
import { readFile } from "@tauri-apps/plugin-fs";
import { extOf, imageDims, mimeForImage } from "./media";
import {
  displayCacheGet,
  displayCacheHas,
  displayCachePut,
  displayCacheSetDisplayed,
} from "./displayCache";

// 档位按 zoom 分 4 级，避免 Chrome 的解码缓存无限膨胀（每档一份位图）。
const ZOOM_BANDS = [
  { max: 1.6, band: "" }, // ≤1.6×：适应尺寸附近，用基础 URL
  { max: 3.2, band: "z2" }, // ~2×
  { max: 6.4, band: "z4" }, // ~4×
  { max: Infinity, band: "z8" }, // ~8×
];
// 缩放停止后延迟换档：连续捏合/滚轮期间不要每帧都触发重解码。
const BAND_SETTLE_MS = 250;
// 连翻热态：距上次翻页不足 2s 说明用户在看图间隙很短的连滑，多预取一张。
const HOT_FLIP_MS = 2000;

/**
 * @param layers    双图缓冲（每层 baseUrl / idx / natW / natH）
 * @param curLayer  当前层的下标
 * @param images    图包内的图片列表
 * @param index     当前序号
 * @param zoom      缩放倍数（决定重解码档位）
 */
export const useViewerImageSource = ({ layers, curLayer, images, index, zoom }) => {
  // 当前层已生效的档位（'' / z2 / z4 / z8）；只有档位变化时才换 src 触发重解码。
  const zoomBand = ref("");
  // 图片头部解析出的原始尺寸缓存（1ms，不解码），用于换图时同帧铺满。
  const dimsCache = new Map();
  const dimsCacheMax = 1024;
  let bandTimer = null;
  let lastFlipAt = 0;

  const markFlip = () => {
    lastFlipAt = Date.now();
  };

  // 当前层显示 URL = 原图 URL + 档位 fragment；邻层始终用基础 URL（zoom=1 无需档位）。
  const urlFor = (baseUrl) => {
    if (!baseUrl) return "";
    return zoomBand.value ? `${baseUrl}#${zoomBand.value}` : baseUrl;
  };

  // 取显示数据：优先命中缓存（复用同一 object URL，浏览器解码缓存直接命中），
  // 否则读盘 + 原图 blob URL 入缓存（LRU + 字节预算，见 utils/displayCache）。
  // 不做自建下采样：Chrome <img> 按显示尺寸降采样解码（60MP 实测 ~18ms），
  // 比 worker 重采样（~700ms）快两个数量级，且 zoom=1 清晰度优于 2048 webp 重编码。
  const getDisplay = async (path) => {
    const hit = displayCacheGet(path);
    if (hit) return { url: hit.url, dims: dimsCache.get(path) || null };
    const bytes = await readFile(path);
    const dims = imageDims(bytes);
    if (dims) {
      dimsCache.set(path, dims);
      if (dimsCache.size > dimsCacheMax) dimsCache.delete(dimsCache.keys().next().value);
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: mimeForImage(path) || "" }));
    // gif 不入缓存（动图可能很大且每次都是新 URL）；其余按预算 LRU 缓存
    if (extOf(path) !== "gif") displayCachePut(path, url, bytes.length);
    return { url, dims };
  };

  // 后台预取后续图：读盘 + 原图 URL 入 displayCache（无解码成本，几乎零开销）。
  // 翻页时邻层命中缓存 → 同帧就位，滑入不用等。
  // gif 跳过（不入缓存，预取了也是泄漏）。
  const prefetchNext = () => {
    if (images.value.length < 2) return;
    const i = index.value;
    const list = images.value;
    const targets = [];
    for (let k = 1; k <= 2; k++) {
      const p = list[i + k];
      if (p && extOf(p.path) !== "gif") targets.push(p.path);
    }
    if (Date.now() - lastFlipAt < HOT_FLIP_MS) {
      const p3 = list[i + 3];
      if (p3 && extOf(p3.path) !== "gif") targets.push(p3.path);
    }
    for (const path of targets) getDisplay(path).catch(() => {});
  };

  // Chrome 放大时不会自动重解码（<img> 保持首次显示尺寸的位图）。
  // 缩放停止后把 src 切到「同一 blob URL + 档位 fragment」→ 按新显示尺寸重解码
  // （实测 ~15ms），放大即时清晰，无需 worker。
  const bandForZoom = (z) =>
    (ZOOM_BANDS.find((b) => z <= b.max) || ZOOM_BANDS[ZOOM_BANDS.length - 1]).band;

  const applyZoomBand = () => {
    if (!layers.value[curLayer.value].baseUrl) return;
    const band = bandForZoom(zoom.value);
    if (band === zoomBand.value) return;
    // 只改档位，显示 URL 由调用方派生（避免和翻页抢同一个赋值点）
    zoomBand.value = band;
  };

  const onZoomSettle = () => {
    clearTimeout(bandTimer);
    bandTimer = setTimeout(applyZoomBand, BAND_SETTLE_MS);
  };
  watch(zoom, onZoomSettle);

  // 换图/翻页后回到适应尺寸：档位归零，显示 URL 回到基础 URL。
  const resetZoomBand = () => {
    zoomBand.value = "";
  };

  // 把一层释放掉：仍被缓存（回看可复用）的 URL 保留，gif / 被淘汰的由我们 revoke。
  const releaseLayer = (l) => {
    if (l.baseUrl && !displayCacheHas(l.baseUrl)) URL.revokeObjectURL(l.baseUrl);
    l.baseUrl = "";
    l.idx = -1;
    l.natW = 0;
    l.natH = 0;
  };

  // 告知 displayCache 屏幕上所有可见 URL（两层）：翻页过渡期间新旧同时可见，
  // 只登记一个会让邻层在 LRU 淘汰时被 revoke 成空白。
  const syncDisplayed = () => {
    displayCacheSetDisplayed(layers.value.map((l) => l.baseUrl));
  };

  // 释放过期的 object URL：仍在缓存里的交给缓存回收，其余自己 revoke。
  const dispose = () => {
    clearTimeout(bandTimer);
  };

  return {
    markFlip,
    resetZoomBand,
    urlFor,
    getDisplay,
    prefetchNext,
    releaseLayer,
    syncDisplayed,
    dispose,
  };
};
