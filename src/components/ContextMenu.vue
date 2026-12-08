<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  cancelConfirm,
  closeContextMenu,
  contextMenuState,
} from "../utils/contextMenu";
import { MAX_STARS, formatStars, scoreToStars, starFill, starsToScore } from "../utils/rating";
import Icon from "./Icon.vue";

const MARGIN = 8;
const menuRef = ref(null);
const pos = ref({ x: 0, y: 0 });
// 悬停预览到的档位；0 = 没悬停，按已存分数显示。
const hoverScore = ref(0);
// 面板换态时指针可能正压在星格上：先禁用命中区，等真实位移或按下再启用，
// 否则「打开面板」这个动作本身就会被当成一次输入。
const armed = ref(false);
// 换态瞬间的指针位置（取打开面板那次点击的坐标），4px 位移从这里算。
let pointerAnchor = { x: 0, y: 0 };
let lastPointer = { x: 0, y: 0 };
// 保存成功后的读屏播报；可见反馈由星级/分值本身承担。
const saveMessage = ref("");

const previewScore = (score) => {
  hoverScore.value = score;
};

const clearPreview = () => {
  hoverScore.value = 0;
};

/** 当前该显示的档位：悬停优先，其次已存。 */
const shownScore = () => hoverScore.value || contextMenuState.rating?.score || 0;

/** 第 i 颗星的填充比例（0 / 0.5 / 1），两处面板共用同一个公式。 */
const fillOf = (i) => starFill(shownScore(), i);

/** 已存档位对应的星值（0 / x.5），用于 aria-checked 与 roving tabindex；预览不参与。 */
const ratingStars = computed(() => scoreToStars(contextMenuState.rating?.score || 0));

/** 10 个半档值，键盘在它们之间移动。 */
const ratingValues = Array.from({ length: MAX_STARS * 2 }, (_, k) => (k + 1) / 2);

const PITCH = 48 + 2; // 星格宽 + 间距
const HALF = 24; // 左半区宽度

/**
 * 悬停预览到半档：按整排坐标算，而不是依赖每颗星的命中区，
 * 这样指针落在 2px 星距里也不会丢命中。
 */
const onRatingPointerMove = (event) => {
  if (!armed.value) {
    if (Math.hypot(event.clientX - pointerAnchor.x, event.clientY - pointerAnchor.y) < 4) return;
    armed.value = true;
  }
  // 触屏没有悬停语义：直接点半区，不在移动过程中改预览。
  if (event.pointerType === "touch") return;
  const row = event.currentTarget;
  const left = row.getBoundingClientRect().left;
  const index = Math.max(0, Math.min(MAX_STARS - 1, Math.floor((event.clientX - left) / PITCH)));
  const within = event.clientX - left - index * PITCH;
  const value = within < HALF ? index + 0.5 : index + 1;
  previewScore(starsToScore(value));
};

const onRatingPointerDown = () => {
  armed.value = true;
};

const pickScore = async (stars, event) => {
  // 双击「评分」入口时，第二次 click 会落在原位换出的星格上；detail > 1 一律不写。
  if (event?.detail > 1) return;
  // 键盘 Enter/Space 的 click detail 是 0：没有指针误写风险，不必等指针激活。
  const fromKeyboard = event?.detail === 0;
  const rating = contextMenuState.rating;
  if (!rating || contextMenuState.busy || (!armed.value && !fromKeyboard)) return;
  const score = starsToScore(stars);
  if (!score) return;
  // 同一档再点不写、也不清除；清除只走显式「清除评分」。
  if (score === (Number(rating.score) || 0)) return;
  contextMenuState.busy = true;
  try {
    await rating.onPick?.(score);
    saveMessage.value = contextMenuState.error ? "" : "已保存";
  } finally {
    contextMenuState.busy = false;
    clearPreview();
  }
};

const clearRating = async () => {
  const rating = contextMenuState.rating;
  if (!rating || contextMenuState.busy) return;
  contextMenuState.busy = true;
  try {
    await rating.onPick?.(0);
    saveMessage.value = contextMenuState.error ? "" : "评分已清除";
  } finally {
    contextMenuState.busy = false;
    clearPreview();
  }
};

const focusRatingValue = (value) => {
  menuRef.value
    ?.querySelector(`.ctx-star-hit[data-score="${value}"]`)
    ?.focus({ preventScroll: true });
};

/** 面板打开后焦点落在当前分值对应的半颗；未评分落 0.5。 */
const focusRatingStar = async () => {
  await nextTick();
  focusRatingValue(ratingStars.value || 0.5);
};

/** 方向键只移动焦点（±0.5，不循环），Enter/Space 交给按钮原生 click 提交。 */
const onRatingKeydown = (event) => {
  const current = Number(event.currentTarget.dataset.score);
  const index = ratingValues.indexOf(current);
  if (index < 0) return;
  let next;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") next = index + 1;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = index - 1;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = ratingValues.length - 1;
  else return;
  if (next < 0 || next >= ratingValues.length) return;
  event.preventDefault();
  focusRatingValue(ratingValues[next]);
};

/** 点星格任意位置：命中半区按钮取 data-score；跨半区点击落到容器时按坐标判半。 */
const onRatingClick = (i, event) => {
  const hit = event.target?.closest?.(".ctx-star-hit");
  let stars = hit ? Number(hit.dataset.score) : NaN;
  if (!Number.isFinite(stars)) {
    const rect = event.currentTarget.getBoundingClientRect();
    stars = event.clientX < rect.left + rect.width / 2 ? i - 0.5 : i;
  }
  if (Number.isFinite(stars)) pickScore(stars, event);
};

/** 关闭时把焦点还给触发单元格；用户点了别处就不抢焦点。 */
const restoreFocus = () => {
  const trigger = contextMenuState.trigger;
  if (!trigger || typeof trigger.focus !== "function") return;
  const active = document.activeElement;
  if (active && active !== document.body && !menuRef.value?.contains(active)) return;
  trigger.focus({ preventScroll: true });
};

const layout = async () => {
  await nextTick();
  const el = menuRef.value;
  if (!el) return;
  let x = contextMenuState.x;
  let y = contextMenuState.y;
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (x + rect.width > vw - MARGIN) x = Math.max(MARGIN, vw - rect.width - MARGIN);
  if (y + rect.height > vh - MARGIN) y = Math.max(MARGIN, vh - rect.height - MARGIN);
  pos.value = { x: Math.round(x), y: Math.round(y) };
};

watch(
  () => ({
    visible: contextMenuState.visible,
    items: contextMenuState.items,
    confirming: contextMenuState.confirming,
    rating: contextMenuState.rating,
  }),
  (state, prev) => {
    if (!contextMenuState.visible) {
      restoreFocus();
      return;
    }
    pos.value = { x: contextMenuState.x, y: contextMenuState.y };
    hoverScore.value = 0;
    const openedRating = Boolean(state.rating && state.rating !== prev?.rating);
    if (openedRating) {
      // 列表 → 星级面板：换态瞬间禁用输入，4px 位移从这次点击的坐标起算。
      armed.value = false;
      saveMessage.value = "";
      pointerAnchor =
        lastPointer.x || lastPointer.y
          ? lastPointer
          : { x: contextMenuState.x, y: contextMenuState.y };
    }
    // 换态（列表 → 星星）会改面板尺寸，位置要重新夹进视口
    layout();
    if (openedRating) focusRatingStar();
  }
);

const onPointerDown = (e) => {
  if (!contextMenuState.visible) return;
  if (menuRef.value && menuRef.value.contains(e.target)) return;
  closeContextMenu();
};

const onKeydown = (e) => {
  if (e.key === "Escape") closeContextMenu();
};

const onScrollCapture = () => {
  if (contextMenuState.visible) closeContextMenu();
};

const onWindowBlur = () => {
  closeContextMenu();
};

const onResize = () => {
  if (contextMenuState.visible) layout();
};

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("scroll", onScrollCapture, true);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("resize", onResize);
  if (contextMenuState.visible) layout();
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown, true);
  document.removeEventListener("keydown", onKeydown, true);
  document.removeEventListener("scroll", onScrollCapture, true);
  window.removeEventListener("blur", onWindowBlur);
  window.removeEventListener("resize", onResize);
});

const onItemSelect = (item, event) => {
  if (event) lastPointer = { x: event.clientX, y: event.clientY };
  if (contextMenuState.busy) return;
  item.onSelect?.();
};

const onConfirm = async () => {
  const confirm = contextMenuState.confirming;
  if (!confirm || contextMenuState.busy) return;
  await confirm.onConfirm?.();
};
</script>

<template>
  <Teleport to="body">
    <div
      v-if="contextMenuState.visible"
      ref="menuRef"
      class="ctx-menu"
      :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
      role="menu"
    >
      <div v-if="contextMenuState.confirming" class="ctx-confirm">
        <div class="ctx-confirm-title">{{ contextMenuState.confirming.label }}</div>
        <p class="ctx-confirm-msg">{{ contextMenuState.confirming.message }}</p>
        <div v-if="contextMenuState.error" class="ctx-error">{{ contextMenuState.error }}</div>
        <div class="ctx-confirm-actions">
          <button class="ctx-btn" :disabled="contextMenuState.busy" @click="cancelConfirm">
            取消
          </button>
          <button
            class="ctx-btn ctx-btn--danger"
            :disabled="contextMenuState.busy"
            @click="onConfirm"
          >
            {{ contextMenuState.busy ? "处理中…" : contextMenuState.confirming.confirmLabel }}
          </button>
        </div>
      </div>

      <div
        v-if="contextMenuState.rating"
        class="ctx-rating"
        @pointermove="onRatingPointerMove"
        @pointerdown="onRatingPointerDown"
      >
        <div class="ctx-rating-head">
          <span class="ctx-rating-label">评分</span>
          <span class="ctx-rating-name">{{ contextMenuState.rating.name }}</span>
        </div>
        <div
          class="ctx-stars"
          :class="{ 'is-armed': armed }"
          role="radiogroup"
          aria-label="评分"
          @pointermove="onRatingPointerMove"
          @pointerleave="clearPreview"
        >
          <!-- click 挂在星格上：触屏 pointerdown 才启用命中区，同一击的
               click 目标可能是 mousedown/mouseup 的公共祖先（星格），收在这里才不会漏。 -->
          <div
            v-for="i in MAX_STARS"
            :key="i"
            class="ctx-star"
            :data-fill="fillOf(i)"
            @click="onRatingClick(i, $event)"
          >
            <!-- 两层同一坐标、同一实心剪影：轨道层在下、金填充在上；整颗只画金层，半颗互补裁剪。 -->
            <Icon
              v-if="fillOf(i) !== 1"
              class="ctx-star-glyph ctx-star-glyph--off"
              id="star-filled"
              :size="26"
              :stroke-width="1.6"
            />
            <Icon
              v-if="fillOf(i) > 0"
              class="ctx-star-glyph ctx-star-glyph--on"
              :class="{ 'is-half': fillOf(i) === 0.5 }"
              id="star-filled"
              :size="26"
              :stroke-width="1.6"
            />
            <button
              type="button"
              class="ctx-star-hit ctx-star-hit--left"
              role="radio"
              :data-score="i - 0.5"
              :aria-label="`${i - 0.5} 星`"
              :aria-checked="ratingStars === i - 0.5 ? 'true' : 'false'"
              :tabindex="(ratingStars || 0.5) === i - 0.5 ? 0 : -1"
              @keydown="onRatingKeydown"
            ></button>
            <button
              type="button"
              class="ctx-star-hit ctx-star-hit--right"
              role="radio"
              :data-score="i"
              :aria-label="`${i} 星`"
              :aria-checked="ratingStars === i ? 'true' : 'false'"
              :tabindex="(ratingStars || 0.5) === i ? 0 : -1"
              @keydown="onRatingKeydown"
            ></button>
          </div>
        </div>
        <!-- 触屏没有悬停：未评分时给静态提示，写入第一条后自行消失。 -->
        <span v-if="!contextMenuState.rating.score" class="ctx-rating-tip">
          点星星左半边可评半颗
        </span>
        <div class="ctx-rating-foot">
          <span class="ctx-rating-value mono">
            {{ shownScore() ? formatStars(shownScore()) : "未评分" }}
          </span>
          <button
            v-if="contextMenuState.rating.score"
            type="button"
            class="ctx-rating-clear"
            @click="clearRating"
          >
            清除评分
          </button>
        </div>
        <div v-if="contextMenuState.error" class="ctx-error ctx-rating-error" role="status" aria-live="polite">
          {{ contextMenuState.error }}
        </div>
        <span class="ctx-sr-status" role="status" aria-live="polite">{{ saveMessage }}</span>
      </div>

      <template v-else-if="!contextMenuState.confirming">
        <button
          v-for="item in contextMenuState.items"
          :key="item.id"
          class="ctx-item"
          :class="{ 'ctx-item--danger': item.danger }"
          role="menuitem"
          @click="onItemSelect(item, $event)"
        >
          <Icon v-if="item.icon" :id="item.icon" :size="16" :stroke-width="1.8" />
          <span class="ctx-label">{{ item.label }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.ctx-menu {
  position: fixed;
  z-index: 10000;
  min-width: 210px;
  max-width: min(300px, calc(100vw - 16px));
  padding: 6px;
  background: var(--panel-solid);
  border: 1px solid var(--line-strong);
  border-radius: 14px;
  box-shadow: var(--shadow-2);
  animation: ctx-pop 0.14s ease-out;
  user-select: none;
  -webkit-user-select: none;
}

.ctx-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 9px 12px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--text-1);
  font-size: 14px;
  font-family: inherit;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--bg-3);
  }

  &:active {
    background: var(--accent-soft);
  }

  &--danger {
    color: var(--accent);
  }

  &--danger:hover {
    background: var(--accent-soft);
  }
}

.ctx-confirm {
  padding: 10px 12px 12px;
}

.ctx-confirm-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
  margin-bottom: 6px;
}

.ctx-confirm-msg {
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-2);
  margin-bottom: 12px;
}

.ctx-error {
  font-size: 12px;
  line-height: 1.4;
  color: var(--accent);
  margin-bottom: 10px;
}

.ctx-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}

.ctx-btn {
  min-height: 40px;
  padding: 0 16px;
  border-radius: 10px;
  border: 1px solid var(--line-strong);
  background: var(--bg-2);
  color: var(--text-1);
  font-size: 14px;
  font-family: inherit;
  cursor: pointer;

  &--danger {
    background: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  &:disabled {
    opacity: 0.55;
    cursor: default;
  }
}

/* ===== 评分面板（菜单第三态） ===== */
.ctx-rating {
  padding: 10px 12px 12px;
  min-width: 232px;
}

.ctx-rating-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 10px;
}

.ctx-rating-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  flex-shrink: 0;
}

.ctx-rating-name {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ctx-stars {
  display: flex;
  gap: 2px;
}

/* 48px 星格 = 两个 24px 半区；星形 26px 在星格正中，星心正好是 50% 分界。 */
.ctx-star {
  position: relative;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
}

/* 两层图标必须落在同一个盒：坐标只在这里定义一次，避免半颗时金层与轨道层错位。 */
.ctx-star-glyph {
  position: absolute;
  left: 11px;
  top: 11px;
  width: 26px;
  height: 26px;
  pointer-events: none;
}

/* 星色只表示分值：实心 = 已选，轨道 = 可选档位；两层都是同一实心剪影，不再叠描边。 */
.ctx-star-glyph--on {
  color: var(--star-on);
}

.ctx-star-glyph--off {
  color: var(--star-off);
}

/* 半颗：金层向中线多盖约 0.1px，消灭接缝抗锯齿的灰线；轨道层不裁剪。 */
.ctx-star-glyph--on.is-half {
  clip-path: inset(0 49.6% 0 0);
}

/* 左右各一个 24×48 命中区；面板刚换出来时先禁用，等真实位移/按下才启用。 */
.ctx-star-hit {
  position: absolute;
  top: 0;
  width: 50%;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
}

.ctx-star-hit--left {
  left: 0;
}

.ctx-star-hit--right {
  left: 50%;
}

.ctx-stars:not(.is-armed) .ctx-star-hit {
  pointer-events: none;
}

/* 触屏发现性：只在粗指针且未评分时显示；桌面有悬停预览，不需要常驻文案。 */
.ctx-rating-tip {
  display: none;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-3);
}

@media (pointer: coarse) {
  .ctx-rating-tip {
    display: block;
    margin-top: 6px;
  }
}

.ctx-rating-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 8px;
  min-height: 24px;
}

.ctx-rating-value {
  font-size: 12px;
  color: var(--text-1);
}

.ctx-rating-clear {
  padding: 4px 2px;
  border: none;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;

  &:hover {
    color: var(--accent);
  }
}

.ctx-rating-error {
  margin: 8px 0 0;
}

/* 读屏专用：保存结果的可见反馈是星级/分值本身，这里只补 aria-live 播报。 */
.ctx-sr-status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@keyframes ctx-pop {  from {
    opacity: 0;
    transform: scale(0.96);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
