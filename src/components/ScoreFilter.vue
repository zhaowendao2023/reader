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
import { MAX_STARS } from "../utils/rating";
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
// 悬停预览：和评分面板一样，指针滑过第 N 颗星就先亮到 N 颗，不写入。
const hoverStars = ref(0);
// 桌面 popover 先渲染再按实测尺寸定位；定位完成前隐藏，避免 0,0 闪现。
const positioned = ref(false);
const pos = ref({ left: 0, top: 0 });

// 0 = 全部；1..5 = 下限档位。面板是单选组，取消只能走「全部」。
const options = Array.from({ length: MAX_STARS + 1 }, (_, i) => ({
  value: i,
  aria: i === 0 ? "全部" : `${i} 星及以上`,
}));

const triggerLabel = computed(() => (props.modelValue > 0 ? `≥${props.modelValue}` : "评分"));
const triggerAria = computed(() =>
  props.modelValue > 0
    ? `按评分筛选，当前 ${props.modelValue} 星及以上`
    : "按评分筛选，当前显示全部"
);
const countText = computed(() =>
  props.matched === null || props.total === null ? "" : `显示 ${props.matched} / ${props.total}`
);
// 实心星数量：悬停优先，其次已应用的下限。0 表示「全部」，整排空心。
const litStars = computed(() => hoverStars.value || props.modelValue);
const isLit = (stars) => stars <= litStars.value;
const setHover = (stars) => {
  hoverStars.value = stars;
};
const clearHover = () => {
  hoverStars.value = 0;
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

const focusOption = (index) => {
  panelRef.value
    ?.querySelector(`.score-option[data-stars="${index}"]`)
    ?.focus({ preventScroll: true });
};

const focusSelected = () => {
  const index = options.findIndex((opt) => opt.value === props.modelValue);
  focusOption(index >= 0 ? index : 0);
};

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
  hoverStars.value = 0;
  if (restore) focusTrigger();
};

const togglePanel = () => {
  if (isOpen.value) closePanel({ restore: false });
  else openPanel();
};

const select = (value, index) => {
  emit("update:modelValue", value);
  if (index !== undefined) focusOption(index);
};

/** 单选组自动激活：方向键移动即选中；Home/End 跳首尾；Enter/Space 选中当前项。 */
const onOptionKeydown = (event, index) => {
  const count = options.length;
  let next;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % count;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + count) % count;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = count - 1;
  else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select(options[index].value, index);
    return;
  } else return;

  event.preventDefault();
  select(options[next].value, next);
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

        <div class="score-options" role="radiogroup" aria-label="最低评分">
          <!-- 与评分面板一致：直接点第 N 颗星 = 只看 ≥N 星，不再排 5 个 chip -->
          <div class="score-stars" @pointerleave="clearHover">
            <button
              v-for="stars in MAX_STARS"
              :key="stars"
              type="button"
              class="score-option score-star"
              role="radio"
              :aria-checked="modelValue === stars ? 'true' : 'false'"
              :aria-label="`${stars} 星及以上`"
              :title="`${stars} 星及以上`"
              :data-stars="stars"
              :tabindex="modelValue === stars ? 0 : -1"
              @pointerenter="setHover(stars)"
              @click="select(stars, stars)"
              @keydown="onOptionKeydown($event, stars)"
            >
              <Icon
                :id="isLit(stars) ? 'star-filled' : 'star'"
                :size="24"
                :stroke-width="1.6"
                class="score-star-glyph"
                :class="{ 'is-on': isLit(stars) }"
              />
            </button>
          </div>

          <div class="score-foot">
            <button
              type="button"
              class="score-option score-all"
              role="radio"
              :aria-checked="modelValue === 0 ? 'true' : 'false'"
              aria-label="全部"
              data-stars="0"
              :tabindex="modelValue === 0 ? 0 : -1"
              @click="select(0, 0)"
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

/* 直接点星：命中区 40px（触屏 48px），星色只表示当前下限与悬停预览。 */
.score-stars {
  display: flex;
  align-items: center;
  gap: 6px;
}

.score-option {
  border: none;
  background: transparent;
  font-family: inherit;
  cursor: pointer;
}

.score-star {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  color: var(--star-off);

  &[aria-checked="true"] {
    color: var(--star-on);
  }
}

.score-star-glyph {
  color: inherit;
}

.score-star-glyph.is-on {
  color: var(--star-on);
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

/* 触屏目标放大：触发器 44px、星格 48px、全部按钮 44px。 */
@media (pointer: coarse) {
  .score-trigger {
    height: 44px;
    padding: 0 12px;
  }

  .score-star {
    width: 48px;
    height: 48px;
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

  .score-panel[data-variant="sheet"] .score-star {
    width: 48px;
    height: 48px;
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
