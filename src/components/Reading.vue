<script setup>
import MobiReading from "./MobiReading.vue";
import { flushProgress, setProgress } from "../utils/progress";
import { enterSystemUIImmersive, exitSystemUIImmersive } from "../utils/systemBar";

const containerRef = ref(null);
const route = useRoute();

// 顶栏/底部翻页条显隐：进入时展示 1.8s，随后淡出；最后一次交互后 3s 自动隐藏。
// 点中间 60%×60% 区域切换显示/收起；隐藏态保留左上角幽灵返回。
const CHROME_INTRO_MS = 1800;
const CHROME_IDLE_MS = 3000;
const show = ref(true);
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
    show.value = false;
  }, ms);
};

// 交互唤醒并重新计时；鼠标移动/按键也可唤出完整栏。
const pokeChrome = () => {
  show.value = true;
  armChromeTimer(CHROME_IDLE_MS);
};

const toggleChrome = () => {
  if (show.value) {
    clearChromeTimer();
    show.value = false;
    return;
  }
  pokeChrome();
};
const indexState = ref({
  nowIndex: 0,
  total: 0,
});
provide("index", indexState);
const progressReady = ref(false);
provide("progressReady", progressReady);
const bookId = ref(null);
provide("bookId", bookId);
provide("toces", ref([]));
provide("show", show);
const bookInfo = ref(null);
onBeforeMount(() => {
  bookId.value = route.params.id;
  const q = route.query;
  const path = String(q.path || "");
  const name = String(q.name || "");
  bookInfo.value = {
    title: name.replace(/\.[^.]+$/, "") || path.split(/[\\/]/).filter(Boolean).pop() || "",
    path,
    ext: String(q.ext || ""),
  };
});

provide("bookInfo", bookInfo);
watch(
  [() => indexState.value.nowIndex, () => indexState.value.total, progressReady],
  ([page, total]) => {
    if (progressReady.value) setProgress(bookId.value, page, total);
  }
);
const boxShow = (e) => {
  const x = e.clientX;
  const y = e.clientY;
  const centerX = window.innerWidth * 0.3;
  const centerY = window.innerHeight * 0.3;
  const centerWidth = window.innerWidth * 0.6;
  const centerHeight = window.innerHeight * 0.6;
  const isInCenter =
    x >= centerX &&
    x <= centerX + centerWidth &&
    y >= centerY &&
    y <= centerY + centerHeight;
  if (isInCenter) {
    toggleChrome();
  }
};

// 点击栏/坞内控件也算交互：仅在栏已显示时延长 3s 停留
const onRootPointerDown = () => {
  if (show.value) armChromeTimer(CHROME_IDLE_MS);
};

const onRootMouseMove = () => pokeChrome();
const onRootKey = () => pokeChrome();

const moveMethods = {
  left: () => {
    containerRef.value?.left();
  },
  right: () => {
    containerRef.value?.right();
  },
  jump: ({ option }) => {
    return {
      onClick() {
        const href = option.href;
        containerRef.value?.jump(href);
      },
    };
  },
  slider: (n) => containerRef.value?.slider?.(n),
};
provide("moveMethods", moveMethods);
onMounted(() => {
  enterSystemUIImmersive();
  // 进入阅读页先完整展示 1.8s，之后靠交互唤出
  show.value = true;
  armChromeTimer(CHROME_INTRO_MS);
  window.addEventListener("mousemove", onRootMouseMove, { passive: true });
  window.addEventListener("keydown", onRootKey);
});
onUnmounted(() => {
  clearChromeTimer();
  window.removeEventListener("mousemove", onRootMouseMove);
  window.removeEventListener("keydown", onRootKey);
  exitSystemUIImmersive();
  void flushProgress();
});
</script>

<template>
  <div class="reader-root" @pointerdown="onRootPointerDown">
    <div class="reader-drag" data-tauri-drag-region></div>
    <TopDrawer />
    <div class="reader-stage" @click="boxShow">
      <ComicReading
        v-if="bookInfo && (bookInfo.ext.endsWith('cbz') || bookInfo.ext.endsWith('zip'))"
        ref="containerRef"
      />
      <EpubReading v-else-if="bookInfo && bookInfo.ext.endsWith('epub')" ref="containerRef" />
      <MobiReading v-else-if="bookInfo && bookInfo.ext.endsWith('mobi')" ref="containerRef" />
      <div v-else class="reader-unsupported">
        不支持的书籍格式：{{ bookInfo?.ext ? "." + bookInfo.ext : "未识别" }}
      </div>
    </div>
    <BottomDrawer />
  </div>
</template>

<style scoped>
.reader-root {
  position: relative;
  height: 100vh;
  overflow: hidden;
  background: var(--bgc, #0b0b0e);
  transition: background-color 0.3s var(--ease-in-out);
}

.reader-stage {
  display: contents;
}

.reader-unsupported {
  display: flex;
  height: 100vh;
  align-items: center;
  justify-content: center;
  padding: 24px;
  font-size: 14px;
  color: var(--text-2, #a1a1aa);
}

.reader-drag {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 16px;
  z-index: 299;
}
</style>
