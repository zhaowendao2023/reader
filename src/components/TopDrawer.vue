<script setup>
import { Window } from "@tauri-apps/api/window";
import { useRouter } from "vue-router";
import { useBooks } from "../store/loadBooks";
import Icon from "./Icon.vue";

const appWindow = new Window("main");
const index = inject("index");
const show = inject("show");
const bookInfo = inject("bookInfo");
const now = computed(() => index.value.nowIndex + 1);
const router = useRouter();
const route = useRoute();
const showModal = ref(false);
const booksStore = useBooks();
const cssVars = booksStore.cssVarsData;

// 排版设置仅对文本类（epub/mobi）生效
const isTextBook = computed(() =>
  bookInfo.value &&
  (bookInfo.value.ext.endsWith("epub") || bookInfo.value.ext.endsWith("mobi"))
);
// 阅读器顶栏随书籍格式切换纸色 / 黑色渐变；kicker 只说明当前格式
const isComicBook = computed(() =>
  bookInfo.value &&
  (bookInfo.value.ext.endsWith("cbz") || bookInfo.value.ext.endsWith("zip"))
);
const kicker = computed(() =>
  isTextBook.value ? "01 / TEXT · 文字书" : isComicBook.value ? "01 / COMIC · 漫画" : "01 / READER · 阅读"
);

const saveCss = () => booksStore.setCss();

const quit = async () => {
  try {
    // 阅读页由来源页 push 进入：能回退就回退，避免把阅读页留在历史里，
    // 否则来源页自己的「返回」会沿历史再次打开这本书。
    if (window.history.state?.back) {
      router.back();
      return;
    }
    const from = route.query.from;
    const back = route.query.back;
    const scope = route.query.scope;
    if (back === "search") {
      // 从搜索结果打开：回搜索页并带原关键词，让 SearchPage 重新渲染结果并恢复位置
      const q = route.query.q;
      await router.push({ path: "/search", query: q ? { q } : {} });
    } else if (back === "recent") {
      await router.push({ path: "/recent", query: scope ? { scope } : {} });
    } else if (back === "home" || back === "shelf" || back === "tags" || back === "browse") {
      await router.push(`/${back}`);
    } else if (typeof from === "string" && from) {
      await router.push({ path: "/browse", query: { path: from } });
    } else {
      await router.push(`/`);
    }
  } catch (err) {
    console.error("路由跳转失败:", err);
  }
};
</script>

<template>
  <transition name="bar">
    <header v-if="show" class="reader-bar" :class="{ 'reader-bar--comic': isComicBook }" data-tauri-drag-region>
      <button class="bar-back" title="返回" @click="quit">
        <Icon id="arrow-left" :size="20" />
      </button>
      <div class="bar-titles" data-tauri-drag-region>
        <span class="bar-kicker">{{ kicker }}</span>
        <div class="bar-title" data-tauri-drag-region>
          <n-ellipsis :tooltip="false">{{ bookInfo.title }}</n-ellipsis>
        </div>
      </div>
      <div class="bar-drag" data-tauri-drag-region @mousedown="appWindow.startDragging"></div>
      <div class="bar-page mono">{{ String(now).padStart(2, "0") }}<i>/</i>{{ index.total }}</div>
      <button class="bar-ico" title="阅读设置" @click="showModal = true">
        <Icon id="sliders-horizontal" :size="19" />
      </button>
    </header>
  </transition>

  <!-- 隐藏态保留左上角幽灵返回：无卡片、无投影，0.62 透明度 -->
  <button v-if="!show" class="reader-ghost-back" title="返回" @click="quit">
    <Icon id="arrow-left" :size="20" />
  </button>

  <transition name="fade">
    <div v-if="showModal" class="settings-mask" @click="showModal = false">
      <section class="settings-panel glass" @click.stop>
        <div class="settings-head">
          <div>
            <div class="kicker">READER SETTINGS</div>
            <h3 class="settings-title">阅读设置</h3>
          </div>
          <button class="settings-close" @click="showModal = false">
            <Icon id="x" :size="17" />
          </button>
        </div>

        <template v-if="isTextBook">
          <div class="set-row">
            <div class="set-info"><span class="set-name">字号</span><span class="set-val mono">{{ cssVars.fontSize }} px</span></div>
            <n-slider v-model:value="cssVars.fontSize" :min="12" :max="28" :step="1" @update:value="saveCss" />
          </div>
          <div class="set-row">
            <div class="set-info"><span class="set-name">段距</span><span class="set-val mono">{{ cssVars.marginBottom }} em</span></div>
            <n-slider v-model:value="cssVars.marginBottom" :min="0.5" :max="3" :step="0.1" @update:value="saveCss" />
          </div>
          <div class="set-row">
            <div class="set-info"><span class="set-name">字距</span><span class="set-val mono">{{ cssVars.letterSpacing }} px</span></div>
            <n-slider v-model:value="cssVars.letterSpacing" :min="0" :max="6" :step="1" @update:value="saveCss" />
          </div>
          <div class="set-row">
            <div class="set-info"><span class="set-name">行高</span><span class="set-val mono">{{ cssVars.lineHeight }}</span></div>
            <n-slider v-model:value="cssVars.lineHeight" :min="1.2" :max="2.4" :step="0.1" @update:value="saveCss" />
          </div>
        </template>
        <div v-else class="set-note">
          <Icon id="info" :size="18" />
          <span>排版设置仅对 EPUB / MOBI 文本书籍生效</span>
        </div>

        <div class="settings-foot">
          <button class="set-btn" @click="booksStore.changeTheme()">
            <Icon :id="booksStore.theme ? 'sun' : 'moon'" :size="16" />
            <span>{{ booksStore.theme ? '浅色' : '深色' }}模式</span>
          </button>
        </div>
      </section>
    </div>
  </transition>
</template>

<style scoped lang="scss">
/* 贴边沉浸栏：通栏、无圆角、无投影。文字页用纸色渐变，漫画/图片页用黑色渐变。 */
.reader-bar {
  --safe-top: max(var(--sys-top, 0px), env(safe-area-inset-top, 0px));
  --safe-left: max(12px, var(--sys-left, 0px), env(safe-area-inset-left, 0px));
  --safe-right: max(12px, var(--sys-right, 0px), env(safe-area-inset-right, 0px));
  --bar-h: 56px;

  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 300;
  height: calc(var(--bar-h) + var(--safe-top));
  padding: var(--safe-top) var(--safe-right) 0 var(--safe-left);
  display: flex;
  align-items: center;
  gap: 10px;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--bgc, #0b0b0e) 96%, transparent) 0%,
    color-mix(in srgb, var(--bgc, #0b0b0e) 60%, transparent) 62%,
    transparent 100%
  );
  color: var(--text-1);
}

.reader-bar--comic {
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.62) 0%, rgba(0, 0, 0, 0.28) 62%, transparent 100%);
  color: #f4f1e9;
}

.bar-back,
.bar-ico {
  display: grid;
  place-items: center;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
  flex-shrink: 0;

  &:hover {
    background: color-mix(in srgb, var(--text-1) 10%, transparent);
  }
}

.reader-bar--comic .bar-back:hover,
.reader-bar--comic .bar-ico:hover {
  background: rgba(255, 255, 255, 0.1);
}

/* 返回 44×44 命中区，设置 40 */
.bar-back {
  width: 44px;
  height: 44px;
  border-radius: 10px;
}

.bar-ico {
  width: 40px;
  height: 40px;
  border-radius: 10px;
}

.bar-titles {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bar-kicker {
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.reader-bar--comic .bar-kicker {
  color: rgba(255, 255, 255, 0.55);
}

.bar-title {
  font-family: var(--sans);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.2;
  color: inherit;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.bar-drag {
  flex: 0 0 40px;
  height: 100%;
}

.bar-page {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  letter-spacing: 0.14em;
  color: var(--text-2);
  white-space: nowrap;
  flex-shrink: 0;

  i {
    font-style: normal;
    color: var(--text-3);
  }
}

.reader-bar--comic .bar-page,
.reader-bar--comic .bar-page i {
  color: rgba(255, 255, 255, 0.62);
}

/* 隐藏态幽灵返回：0.62 透明度，无卡片、无投影 */
.reader-ghost-back {
  position: fixed;
  z-index: 299;
  top: calc(max(var(--sys-top, 0px), env(safe-area-inset-top, 0px)) + 8px);
  left: max(12px, var(--sys-left, 0px), env(safe-area-inset-left, 0px));
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 10px;
  background: color-mix(in srgb, var(--text-1) 8%, transparent);
  color: var(--text-2);
  opacity: 0.62;
  cursor: pointer;
  transition: opacity 0.28s var(--ease-out), background 0.2s, color 0.2s;

  &:hover {
    opacity: 0.9;
    color: var(--text-1);
  }
}

/* 设置面板 */
.settings-mask {
  position: fixed;
  inset: 0;
  z-index: 400;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
}

.settings-panel {
  width: min(520px, calc(100vw - 40px));
  border-radius: 22px;
  padding: 26px 28px 24px;
  box-shadow: var(--shadow-2);
}

.settings-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 24px;
}

.settings-title {
  font-family: var(--serif);
  font-size: 24px;
  font-weight: 700;
  margin-top: 8px;
  color: var(--text-1);
}

.settings-close {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.22s;

  &:hover {
    color: var(--accent);
    border-color: var(--accent);
  }
}

.set-row {
  padding: 14px 0;
  border-bottom: 1px solid var(--line);
  &:last-of-type {
    border-bottom: none;
  }
}

.set-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.set-name {
  font-size: 14px;
  color: var(--text-1);
  font-weight: 500;
}

.set-val {
  font-size: 11px;
  color: var(--accent);
  letter-spacing: 0.08em;
}

.set-note {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px;
  border: 1px dashed var(--line-strong);
  border-radius: 14px;
  color: var(--text-2);
  font-size: 13.5px;
}

.settings-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 20px;
}

.set-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 18px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.22s;

  &:hover {
    color: var(--accent);
    border-color: var(--accent);
  }
}

/* 手机 <640：栏高 52，标题与 kicker 单行省略 */
@media (max-width: 639px) {
  .reader-bar {
    --bar-h: 52px;
    gap: 6px;
  }

  .bar-title {
    font-size: 14px;
  }

  .bar-kicker {
    font-size: 9px;
  }
}

/* 短横屏（高 ≤480 且横放）：栏高 48 */
@media (max-height: 480px) and (orientation: landscape) {
  .reader-bar {
    --bar-h: 48px;
  }
}

/* 过渡：只做淡出/上移，不再和居中定位的 translateX 打架 */
.bar-enter-active,
.bar-leave-active {
  transition: opacity 0.28s var(--ease-out), transform 0.28s var(--ease-out);
}
.bar-enter-from,
.bar-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
