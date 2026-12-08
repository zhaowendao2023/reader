<!--
  列表页共用的封面单元格：封面卡 + 名称 + 占位插槽。
  Home / 收藏 / 搜索 / 标签四处的单元格样式与结构只有一份，页面只传条目、封面地址与点击行为。
  data-key / data-kind 落在根节点，封面观察器与右键菜单靠它寻址。
-->
<script setup>
import BookCover from "./BookCover.vue";
import MediaCover from "./MediaCover.vue";

defineOptions({ name: "CoverCell" });

const props = defineProps({
  item: { type: Object, required: true },
  src: { type: String, default: "" },
  folder: { type: String, default: "" },
  meta: { type: Boolean, default: true },
  index: { type: Number, default: 0 },
  // 单行省略（n-ellipsis）与纯文本两态：纯文本按下方 .book-name 的 2 行截断
  ellipsis: { type: Boolean, default: true },
  progress: { type: Number, default: null },
  // 评分档位（1..10）；0 不显示角标
  score: { type: Number, default: 0 },
});

const kind = computed(() => props.item.kind || "comic");
</script>

<template>
  <!-- tabindex=-1：只让菜单关闭时能把焦点还给这个单元格，不进 Tab 顺序 -->
  <li class="book-cell" :data-key="item.key" :data-kind="kind" tabindex="-1">
    <BookCover
      v-if="kind === 'comic'"
      :src="src"
      :ext="item.ext"
      :folder="folder"
      :meta="meta"
      :progress="progress"
      :score="score"
      :data-key="item.key"
      data-kind="comic"
    />
    <MediaCover
      v-else
      :kind="kind"
      :ext="item.ext"
      :count="item.count"
      :child-count="item.childCount"
      :video-count="item.videoCount"
      :image-count="item.imageCount"
      :index="index"
      :folder="folder"
      :src="src"
      :meta="meta"
      :score="score"
      :data-key="item.key"
      :data-kind="kind"
    />
    <div class="book-name">
      <n-ellipsis v-if="ellipsis" :tooltip="false">{{ item.name }}</n-ellipsis>
      <template v-else>{{ item.name }}</template>
    </div>
    <slot />
  </li>
</template>

<style scoped>
.book-cell {
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  /* 屏外卡片跳过布局/绘制：封面数量多时避免快速滚动整屏 reflow/白屏 */
  content-visibility: auto;
  contain-intrinsic-size: auto 300px;
  -webkit-touch-callout: none;
  user-select: none;
}

.book-name {
  font-size: 12.5px;
  color: var(--text-2);
  line-height: 1.35;
  text-align: center;
  padding: 0 2px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

@media (max-width: 480px) {
  .book-name {
    display: none;
  }
}
</style>
