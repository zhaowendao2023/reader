/**
 * 书籍（漫画/电子书）封面卡。
 *
 * 四个页面（Home / 收藏 / 搜索 / 标签）各自复制过同一段「封面 + 占位图标 +
 * 格式/来源角标」模板与样式；样式统一放在 global.css，本组件只负责结构。
 * 属性（data-key / data-kind）会透传到根节点，供封面观察器与右键菜单寻址。
 */
<script setup>
import Icon from "./Icon.vue";
import { scoreToStars } from "../utils/rating";

defineOptions({ name: "BookCover" });

const props = defineProps({
  src: { type: String, default: "" },
  ext: { type: String, default: "" },
  folder: { type: String, default: "" },
  // 是否显示角标（格式后缀 + 所属收藏文件夹）
  meta: { type: Boolean, default: true },
  // 阅读比例 0~1；null 表示没有进度
  progress: { type: Number, default: null },
  // 评分档位（1..10）；由页面从 ratings store 传入，组件不依赖 store
  score: { type: Number, default: 0 },
});

const isDone = computed(() => props.progress != null && props.progress >= 1);
</script>

<template>
  <div class="book-cover">
    <img v-if="src" :src="src" class="book-cover-img" alt="" loading="lazy" decoding="async" />
    <span v-else class="book-cover-ph"><Icon id="book-open" :size="34" /></span>
    <span
      v-if="score > 0"
      class="cover-score mono"
      :aria-label="`评分 ${scoreToStars(score)} 星`"
    >
      <Icon id="star-filled" :size="10" class="cover-score-star" />
      <span>{{ scoreToStars(score) }}</span>
    </span>
    <template v-if="meta">
      <span class="book-ext mono">{{ String(ext).toUpperCase() }}</span>
      <span v-if="folder" class="book-folder mono">{{ folder }}</span>
    </template>
    <span
      v-if="progress != null"
      class="book-progress"
      :class="{ 'book-progress--done': isDone }"
      :style="{ width: (progress * 100).toFixed(2) + '%' }"
    ></span>
  </div>
</template>
