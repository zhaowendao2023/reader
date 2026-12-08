<!--
  评分下限过滤条：点几颗星就只留下「≥ 该分数」的条目。

  语义是单向下限（点 3 星 = 3 星及以上），不是精确匹配，所以文案写「≥ ★★★」。
  再点当前档位或「全部」回到不筛——过滤条只有这一个入口，不引入第二套状态。

  挂载点在书架类页面（Home 漫画网格 / 收藏夹书架），由页面决定筛的是哪份列表；
  状态放在 useUI（会话态），重开应用回到「全部」。
-->
<script setup>
import { MAX_STARS } from "../utils/rating";
import Icon from "./Icon.vue";

const props = defineProps({
  /** 当前下限，星值（0 / 1 / 2 … 5），0 = 全部 */
  modelValue: { type: Number, default: 0 },
  /** 过滤后剩余条数，用于展示「显示 N / M」 */
  matched: { type: Number, default: null },
  total: { type: Number, default: null },
});

const emit = defineEmits(["update:modelValue"]);

const levels = Array.from({ length: MAX_STARS }, (_, i) => i + 1);

const active = (stars) => props.modelValue === stars;

const pick = (stars) => {
  // 点当前档位 = 取消筛选，避免「选上了就退不回去」
  emit("update:modelValue", active(stars) ? 0 : stars);
};

const clear = () => emit("update:modelValue", 0);
</script>

<template>
  <div
    class="score-filter"
    :class="{ 'is-on': modelValue > 0 }"
    role="group"
    aria-label="按评分筛选"
  >
    <span class="sf-label mono">评分 ≥</span>

    <button
      type="button"
      class="sf-chip sf-chip--all"
      :class="{ active: modelValue === 0 }"
      title="显示全部"
      :aria-pressed="modelValue === 0"
      @click="clear"
    >
      全部
    </button>

    <button
      v-for="stars in levels"
      :key="stars"
      type="button"
      class="sf-chip"
      :class="{ active: active(stars) }"
      :title="`${stars} 星及以上`"
      :aria-label="`${stars} 星及以上`"
      :aria-pressed="active(stars)"
      @click="pick(stars)"
    >
      <span class="sf-chip-stars" aria-hidden="true">
        <Icon v-for="n in stars" :key="n" id="star-filled" :size="11" :stroke-width="0" />
      </span>
    </button>

    <span
      v-if="modelValue > 0 && matched !== null && total !== null"
      class="sf-count mono"
      aria-live="polite"
    >
      显示 {{ matched }} / {{ total }}
    </span>
  </div>
</template>

<style scoped lang="scss">
.score-filter {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 22px;
}

.sf-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  margin-right: 4px;
  font-size: 10.5px;
  letter-spacing: 0.16em;
  color: var(--text-3);
  text-transform: uppercase;
  white-space: nowrap;
}

.sf-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  height: 32px;
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: color-mix(in srgb, var(--bg-2) 62%, transparent);
  color: var(--text-2);
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.2s, color 0.2s, background 0.2s, transform 0.2s var(--ease-out);

  &:hover {
    border-color: var(--accent);
    color: var(--accent);
    transform: translateY(-1px);
  }

  &.active {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
}

.sf-chip-stars {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  /* 星色只表示分值；选中态由 chip 的边框/底色/字重表达，不靠把星星染成强调色 */
  color: var(--star-on);
}

.sf-count {
  flex-shrink: 0;
  margin-left: 2px;
  font-size: 10.5px;
  color: var(--text-3);
  white-space: nowrap;
}

/* 窄屏单行横向滚动：比换行省首屏高度；两端渐隐提示还有内容。 */
@media (max-width: 600px) {
  .score-filter {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding: 2px 12px;
    scrollbar-width: none;
    mask-image: linear-gradient(90deg, transparent, #000 12px, #000 calc(100% - 12px), transparent);
    -webkit-mask-image: linear-gradient(90deg, transparent, #000 12px, #000 calc(100% - 12px), transparent);
  }

  .score-filter::-webkit-scrollbar {
    display: none;
  }
}

/* 触屏命中区随输入方式放大；桌面保持 32px。 */
@media (pointer: coarse) {
  .sf-chip {
    height: 44px;
    padding: 0 14px;
  }
}

@media (hover: none) {
  .sf-chip:hover {
    transform: none;
  }
}
</style>
