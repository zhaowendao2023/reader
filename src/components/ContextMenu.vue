<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  cancelConfirm,
  closeContextMenu,
  contextMenuState,
} from "../utils/contextMenu";
import { MAX_STARS, formatStars, scoreToStars, starsToScore } from "../utils/rating";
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

/** 实心星数量。存量 x.5 不在 UI 上做半颗，只按整颗填；分值文案仍按原值显示。 */
const filledStars = computed(() => Math.floor(scoreToStars(shownScore())));

const starUnder = (event) => {
  const star = event.target?.closest?.(".ctx-star");
  const stars = star?.parentElement;
  if (!star || !stars) return 0;
  return Array.prototype.indexOf.call(stars.children, star) + 1;
};

const onRatingPointerMove = (event) => {
  if (!armed.value) {
    if (Math.hypot(event.clientX - pointerAnchor.x, event.clientY - pointerAnchor.y) < 4) return;
    armed.value = true;
  }
  const stars = starUnder(event);
  if (stars >= 1 && stars <= MAX_STARS) previewScore(starsToScore(stars));
  else clearPreview();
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

/** 面板打开后把焦点放到与当前分值对应的星；未评分放到第一颗。 */
const focusRatingStar = async () => {
  await nextTick();
  const hits = menuRef.value?.querySelectorAll(".ctx-star-hit");
  if (!hits?.length) return;
  const stars = Math.floor(scoreToStars(contextMenuState.rating?.score || 0));
  const index = Math.max(0, Math.min(hits.length - 1, stars - 1));
  hits[index]?.focus({ preventScroll: true });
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
        <div class="ctx-stars" :class="{ 'is-armed': armed }" @pointerleave="clearPreview">
          <!-- click 挂在星格上：触屏 pointerdown 才启用命中区，同一击的
               click 目标会是 mousedown/mouseup 的公共祖先（星格），收在这里才不会漏。 -->
          <div v-for="i in MAX_STARS" :key="i" class="ctx-star" @click="pickScore(i, $event)">
            <Icon
              class="ctx-star-glyph"
              :class="i <= filledStars ? 'ctx-star-glyph--on' : 'ctx-star-glyph--off'"
              :id="i <= filledStars ? 'star-filled' : 'star'"
              :size="26"
              :stroke-width="1.6"
            />
            <button
              type="button"
              class="ctx-star-hit"
              :data-stars="i"
              :aria-label="`${i} 星`"
              :title="`${i} 星`"
            ></button>
          </div>
        </div>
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

.ctx-star {
  position: relative;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

/* 星色只表示分值：实心 = 已选，空心 = 可选档位，不再叠 opacity 调暗。 */
.ctx-star-glyph--on {
  color: var(--star-on);
}

.ctx-star-glyph--off {
  color: var(--star-off);
}

/* 整颗一个命中区；面板刚换出来时先禁用，等真实位移/按下才启用。 */
.ctx-star-hit {
  position: absolute;
  inset: 0;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}

.ctx-stars:not(.is-armed) .ctx-star-hit {
  pointer-events: none;
}

@media (pointer: coarse) {
  .ctx-star {
    width: 48px;
    height: 48px;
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
