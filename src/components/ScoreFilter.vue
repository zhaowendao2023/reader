<!--
  评分下限筛选：hero 元信息行右端的一个紧凑触发器 + 展开面板。

  为什么不再是整行 chip：用户明确否掉了「页面顶部常驻一行筛选」的做法，
  并要求后续筛选类功能不要再往页面挤行。这里把「档位」降为面板内容，
  页面顶部只保留 hero 自带的行；以后新增筛选条件在同一个面板里按分组追加。

  语义不变：单选「≥ N 星」，0 = 全部。状态仍由页面通过 v-model 读写
  `ui.scoreFilter`，作用域（home / display）由页面决定。
  桌面是锚定 popover，≤600px 是底部弹层（与书架页的滚动行为、拇指区匹配）。
-->
<script setup>
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref } from "vue";
import { MAX_STARS, starFill, starsToScore } from "../utils/rating";
import Icon from "./Icon.vue";

const props = defineProps({
  /** 当前下限，星值（0 / 1 … 5），0 = 全部 */
  modelValue: { type: Number, default: 0 },
  /** 过滤后剩余条数，用于面板底部的「显示 N / M」 */
  matched: { type: Number, default: null },
  total: { type: Number, default: null },
});

const emit = defineEmits(["update:modelValue"]);

const MARGIN = 8;
const SHEET_MEDIA = "(max-width: 600px)";

const triggerRef = ref(null);
const panelRef = ref(null);
const isOpen = ref(false);
const isSheet = ref(false);
// 悬停预览：和评分面板一样，指针滑过半档就先亮到该档，不写入。
// null = 无预览（不要用 0 来表示，「全部」本身就是 0 档）。
const hoverStars = ref(null);
// 桌面 popover 先渲染再按实测尺寸定位；定位完成前隐藏，避免 0,0 闪现。
const positioned = ref(false);
const pos = ref({ left: 0, top: 0 });

// 0 = 全部；0.5..5 = 下限档位（10 个半档）。面板是单选组，取消只能走「全部」。
const options = [
  { value: 0, aria: "全部" },
  ...Array.from({ length: MAX_STARS * 2 }, (_, k) => {
    const value = (k + 1) / 2;
    return { value, aria: `${value} 星及以上` };
  }),
];

const triggerLabel = computed(() => (props.modelValue > 0 ? `≥${props.modelValue}` : "评分"));
const triggerAria = computed(() =>
  props.modelValue > 0
    ? `按评分筛选，当前 ${props.modelValue} 星及以上`
    : "按评分筛选，当前显示全部"
);
const countText = computed(() =>
  props.matched === null || props.total === null ? "" : `显示 ${props.matched} / ${props.total}`
);
// 悬停优先，其次已应用的下限；null 表示没有预览。0 = 悬停「全部」，整排空心。
const litStars = computed(() =>
  hoverStars.value === null ? props.modelValue : hoverStars.value
);
// 两处面板共用同一套半颗填充：第 i 颗星 0 / 0.5 / 1。
const fillOf = (i) => starFill(starsToScore(litStars.value), i);
const setHover = (event, stars) => {
  // 触屏没有悬停语义，直接点半区；避免 tap 的 pointerenter 把预览粘住。
  if (event?.pointerType === "touch") return;
  hoverStars.value = stars;
};
const clearHover = () => {
  hoverStars.value = null;
};

const readVariant = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia(SHEET_MEDIA).matches;

const syncVariant = () => {
  isSheet.value = readVariant();
};

const panelStyle = computed(() => {
  if (isSheet.value) return undefined;
  if (!positioned.value) return { visibility: "hidden" };
  return { left: `${pos.value.left}px`, top: `${pos.value.top}px` };
});

const focusTrigger = () => triggerRef.value?.focus({ preventScroll: true });

const focusOption = (value) => {
  panelRef.value
    ?.querySelector(`.score-option[data-score="${value}"]`)
    ?.focus({ preventScroll: true });
};

const focusSelected = () => focusOption(props.modelValue);

/**
 * 桌面 popover：默认贴在触发器上方 8px、右缘对齐；横向钳在视口 8px，
 * 上方空间不足就翻到下方，下方也不够则整体上移（面板自身 max-height 内滚动）。
 */
const layout = () => {
  const panel = panelRef.value;
  const trigger = triggerRef.value;
  if (!panel || !trigger) return;
  const t = trigger.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = t.right - p.width;
  left = Math.min(Math.max(MARGIN, left), vw - p.width - MARGIN);

  let top = t.top - p.height - MARGIN;
  if (top < MARGIN) {
    const below = t.bottom + MARGIN;
    top = below + p.height <= vh - MARGIN ? below : Math.max(MARGIN, vh - p.height - MARGIN);
  }

  pos.value = { left: Math.round(left), top: Math.round(top) };
  positioned.value = true;
};

const openPanel = async () => {
  syncVariant();
  isOpen.value = true;
  positioned.value = isSheet.value;
  await nextTick();
  if (!isSheet.value) layout();
  // 定位结果（visibility: hidden → visible）先落到 DOM，否则对隐藏元素的 focus() 会被忽略。
  await nextTick();
  focusSelected();
};

const closePanel = ({ restore = true } = {}) => {
  if (!isOpen.value) return;
  isOpen.value = false;
  positioned.value = false;
  hoverStars.value = null;
  if (restore) focusTrigger();
};

const togglePanel = () => {
  if (isOpen.value) closePanel({ restore: false });
  else openPanel();
};

const select = (value) => {
  emit("update:modelValue", value);
  focusOption(value);
};

/** 单选组自动激活：方向键按 0.5 档移动即选中（首尾循环）；Home/End 跳首尾。 */
const onOptionKeydown = (event, value) => {
  const index = options.findIndex((opt) => opt.value === value);
  if (index < 0) return;
  const count = options.length;
  let next;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % count;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + count) % count;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select(value);
    return;
  } else return;

  event.preventDefault();
  select(options[next].value);
};

/** 弹层是模态：Tab 在面板内循环，不跑到背景页面。 */
const onPanelKeydown = (event) => {
  if (event.key !== "Tab" || !isSheet.value) return;
  const panel = panelRef.value;
  if (!panel) return;
  const focusables = Array.from(panel.querySelectorAll("button:not([disabled])")).filter(
    (el) => el.tabIndex >= 0
  );
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!panel.contains(active)) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
};

/**
 * Tab 离开桌面面板即关闭，且不抢焦点；点触发器本身不在此关闭，
 * 交给按钮的 click 做 toggle，避免「先关再开」。
 */
const onPanelFocusout = (event) => {
  if (!isOpen.value || isSheet.value) return;
  const to = event.relatedTarget;
  if (to && (panelRef.value?.contains(to) || triggerRef.value?.contains(to))) return;
  closePanel({ restore: false });
};

const onDocumentPointerDown = (event) => {
  if (!isOpen.value || isSheet.value) return;
  const target = event.target;
  if (panelRef.value?.contains(target) || triggerRef.value?.contains(target)) return;
  closePanel({ restore: false });
};

const onDocumentKeydown = (event) => {
  if (!isOpen.value || event.key !== "Escape") return;
  event.preventDefault();
  closePanel({ restore: true });
};

// 桌面面板悬空时页面一滚就脱离触发器，直接关闭；手机弹层由 scrim 挡住背景滚动。
// 面板自身内部滚动（内容超出 max-height）不算，否则调档时会被误关。
const onDocumentScroll = (event) => {
  if (!isOpen.value || isSheet.value) return;
  if (panelRef.value?.contains(event.target)) return;
  closePanel({ restore: false });
};

const onWindowResize = () => {
  const next = readVariant();
  if (isOpen.value && next !== isSheet.value) {
    closePanel({ restore: false });
    isSheet.value = next;
    return;
  }
  isSheet.value = next;
  if (isOpen.value && !isSheet.value) layout();
};

onMounted(() => {
  syncVariant();
  document.addEventListener("pointerdown", onDocumentPointerDown, true);
  document.addEventListener("keydown", onDocumentKeydown, true);
  document.addEventListener("scroll", onDocumentScroll, true);
  window.addEventListener("resize", onWindowResize);
});

// 页面被 keep-alive 缓存后，Teleport 到 body 的面板不会随页面隐藏：
// 离开书架页时必须主动收起，否则会盖在别的页面上。
onDeactivated(() => closePanel({ restore: false }));

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown, true);
  document.removeEventListener("scroll", onDocumentScroll, true);
  window.removeEventListener("resize", onWindowResize);
});
</script>

<template>
  <div class="score-filter-root">
    <button
      ref="triggerRef"
      type="button"
      class="score-trigger"
      :class="{ 'is-on': modelValue > 0, 'is-open': isOpen }"
      :aria-expanded="isOpen ? 'true' : 'false'"
      aria-haspopup="dialog"
      aria-controls="score-filter-panel"
      :aria-label="triggerAria"
      @click="togglePanel"
    >
      <Icon id="star-filled" :size="12" :stroke-width="0" class="score-trigger-star" />
      <span class="score-trigger-label">{{ triggerLabel }}</span>
      <Icon id="chevron-down" :size="10" class="score-trigger-caret" />
    </button>
  </div>

  <Teleport to="body">
    <div v-if="isOpen" class="score-layer">
      <div v-if="isSheet" class="score-scrim" @click="closePanel({ restore: true })"></div>
      <div
        id="score-filter-panel"
        ref="panelRef"
        class="score-panel"
        :data-variant="isSheet ? 'sheet' : 'popover'"
        role="dialog"
        aria-label="评分筛选"
        :aria-modal="isSheet ? 'true' : undefined"
        :style="panelStyle"
        @keydown="onPanelKeydown"
        @focusout="onPanelFocusout"
      >
        <div v-if="isSheet" class="score-sheet-head">
          <span class="score-sheet-title">评分筛选</span>
          <button
            type="button"
            class="score-close"
            aria-label="关闭评分筛选"
            @click="closePanel({ restore: true })"
          >
            <Icon id="x" :size="18" />
          </button>
        </div>

        <div class="score-head">
          <span class="score-group-title mono">评分下限</span>
          <span class="score-value mono">{{ modelValue > 0 ? `≥ ${modelValue} 星` : "全部" }}</span>
        </div>

        <div
          class="score-options"
          role="radiogroup"
          aria-label="最低评分"
          @pointerleave="clearHover"
        >
          <!-- 与评分面板一致：点第 N 颗星左半 = ≥(N-0.5)，右半 = ≥N，共 10 档 -->
          <div class="score-stars">
            <div v-for="i in MAX_STARS" :key="i" class="score-star" :data-fill="fillOf(i)">
              <!-- 两层同一坐标、同一实心剪影：轨道层在下、金填充在上；整颗只画金层，半颗互补裁剪。 -->
              <Icon
                v-if="fillOf(i) !== 1"
                class="score-star-glyph score-star-glyph--off"
                id="star-filled"
                :size="26"
                :stroke-width="1.6"
              />
              <Icon
                v-if="fillOf(i) > 0"
                class="score-star-glyph score-star-glyph--on"
                :class="{ 'is-half': fillOf(i) === 0.5 }"
                id="star-filled"
                :size="26"
                :stroke-width="1.6"
              />
              <button
                type="button"
                class="score-option score-star-half score-star-half--left"
                role="radio"
                :data-score="i - 0.5"
                :aria-label="`${i - 0.5} 星及以上`"
                :title="`${i - 0.5} 星及以上`"
                :aria-checked="modelValue === i - 0.5 ? 'true' : 'false'"
                :tabindex="modelValue === i - 0.5 ? 0 : -1"
                @pointerenter="setHover($event, i - 0.5)"
                @click="select(i - 0.5)"
                @keydown="onOptionKeydown($event, i - 0.5)"
              ></button>
              <button
                type="button"
                class="score-option score-star-half score-star-half--right"
                role="radio"
                :data-score="i"
                :aria-label="`${i} 星及以上`"
                :title="`${i} 星及以上`"
                :aria-checked="modelValue === i ? 'true' : 'false'"
                :tabindex="modelValue === i ? 0 : -1"
                @pointerenter="setHover($event, i)"
                @click="select(i)"
                @keydown="onOptionKeydown($event, i)"
              ></button>
            </div>
          </div>

          <div class="score-foot">
            <button
              type="button"
              class="score-option score-all"
              role="radio"
              :aria-checked="modelValue === 0 ? 'true' : 'false'"
              aria-label="全部"
              data-score="0"
              :tabindex="modelValue === 0 ? 0 : -1"
              @pointerenter="setHover($event, 0)"
              @click="select(0)"
              @keydown="onOptionKeydown($event, 0)"
            >
              全部
            </button>
            <span v-if="countText" class="score-count mono" role="status" aria-live="polite">
              {{ countText }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
/* 触发器由页面放进 .hero-meta，靠 margin-left:auto 固定在最右，统计文案先截断。 */
.score-filter-root {
  display: flex;
  flex: 0 0 auto;
  margin-left: auto;
  min-width: 0;
}

.score-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-2) 62%, transparent);
  color: var(--text-2);
  font-family: var(--mono);
  font-size: 11px;
  letter-spacing: 0.12em;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.2s var(--ease-out), color 0.2s var(--ease-out),
    background 0.2s var(--ease-out);

  &:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  /* 已应用：由边框 + 底色 + 字重表达，文字用 --text-1 保证小字号对比度。 */
  &.is-on {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--text-1);
    font-weight: 600;
  }

  /* 展开态用强调色，覆盖 is-on 的文字色；焦点轮廓由全局 :focus-visible 承担。 */
  &.is-open {
    border-color: var(--accent);
    color: var(--accent);
  }
}

.score-trigger-star {
  color: var(--star-on);
}

.score-trigger-caret {
  transition: transform 0.14s var(--ease-out);
}

.score-trigger.is-open .score-trigger-caret {
  transform: rotate(180deg);
}

/* ===== 面板 ===== */
.score-scrim {
  position: fixed;
  inset: 0;
  z-index: 9999;
  background: rgba(0, 0, 0, 0.38);
  touch-action: none;
  overscroll-behavior: contain;
  animation: score-scrim-in 0.18s var(--ease-out);
}

.score-panel {
  position: fixed;
  z-index: 10000;
  width: 280px;
  max-width: calc(100vw - 16px);
  max-height: min(70vh, 480px);
  padding: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--panel-solid);
  border: 1px solid var(--line-strong);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  user-select: none;
  -webkit-user-select: none;
  animation: score-pop-in 0.14s var(--ease-out);

  &[data-variant="sheet"] {
    left: 12px;
    right: 12px;
    bottom: 0;
    width: auto;
    max-width: none;
    max-height: min(80vh, 560px);
    padding: 16px 16px calc(16px + env(safe-area-inset-bottom));
    border-radius: 20px 20px 0 0;
    animation: score-sheet-in 0.18s var(--ease-out);
  }
}

.score-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.score-sheet-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.score-close {
  width: 44px;
  height: 44px;
  margin: -6px -6px -6px 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: color 0.2s var(--ease-out), background 0.2s var(--ease-out);

  &:hover {
    color: var(--accent);
    background: var(--bg-3);
  }
}

.score-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.score-group-title {
  font-size: 11px;
  letter-spacing: 0.12em;
  color: var(--text-3);
}

.score-value {
  font-size: 10.5px;
  color: var(--text-3);
}

.score-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 直接点星：星格 48×48 = 左右各 24 的命中区；星色只表示当前下限与悬停预览。 */
.score-stars {
  display: flex;
  align-items: center;
  gap: 2px;
}

.score-option {
  border: none;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}

.score-star {
  position: relative;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
}

/* 两层图标必须落在同一个盒：坐标只在这里定义一次，避免半颗时金层与轨道层错位。 */
.score-star-glyph {
  position: absolute;
  left: 11px;
  top: 11px;
  width: 26px;
  height: 26px;
  pointer-events: none;
}

/* 星色只表示分值：实心 = 当前下限/悬停档位，轨道 = 未达档位；两层都是同一实心剪影。 */
.score-star-glyph--on {
  color: var(--star-on);
}

.score-star-glyph--off {
  color: var(--star-off);
}

/* 半颗：金层向中线多盖约 0.1px，消灭接缝抗锯齿的灰线；轨道层不裁剪。 */
.score-star-glyph--on.is-half {
  clip-path: inset(0 49.6% 0 0);
}

.score-star-half {
  position: absolute;
  top: 0;
  width: 50%;
  height: 100%;
  padding: 0;
  border-radius: 8px;

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
}

.score-star-half--left {
  left: 0;
}

.score-star-half--right {
  left: 50%;
}

/* 取消筛选仍要显式入口：文字按钮放底部，不再占一排 chip。 */
.score-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 4px;
}

.score-all {
  min-height: 32px;
  padding: 0 2px;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1;
  text-decoration: underline;
  text-underline-offset: 2px;

  &:hover {
    color: var(--accent);
  }

  &[aria-checked="true"] {
    color: var(--text-1);
    font-weight: 600;
    text-decoration: none;
  }
}

.score-count {
  font-size: 10.5px;
  color: var(--text-3);
}

/* 触屏目标放大：触发器 44px、全部按钮 44px（星格两种输入都保持 48px）。 */
@media (pointer: coarse) {
  .score-trigger {
    height: 44px;
    padding: 0 12px;
  }

  .score-all {
    min-height: 44px;
  }
}

/* 手机（≤600px）一律走底部弹层；即便模拟器/鼠标环境也保持 44px 触控目标。 */
@media (max-width: 600px) {
  .score-trigger {
    height: 44px;
    padding: 0 12px;
  }

  .score-panel[data-variant="sheet"] .score-all {
    min-height: 44px;
  }
}

@keyframes score-pop-in {
  from {
    opacity: 0;
    transform: translateY(5px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes score-sheet-in {
  from {
    opacity: 0;
    transform: translateY(100%);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes score-scrim-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .score-panel,
  .score-scrim {
    animation: none;
  }
}
</style>
