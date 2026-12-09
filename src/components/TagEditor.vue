<script setup>
import { computed, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useTags } from "../store/tags";
import { tagColor, hexToRgba } from "../utils/tagColor";
import { TAG_KINDS, inferTagKindFromTitle } from "../utils/tagKind";
import Icon from "./Icon.vue";

const tagsStore = useTags();

const selected = ref(new Set());
const input = ref("");
const saving = ref(false);
const errorMsg = ref("");
// 本会话新增标签的类型：name -> kind（创建时按标题自动推荐，可当场修改）
const newKinds = ref({});
// 「全部标签」区的独立筛选：只筛已有标签，不承担新建
const existingFilter = ref("");
const existingFilterInput = ref(null);
// 大小写命中已有标签时的中性提示（2.4s 自动消失）
const existingHint = ref("");
let existingHintTimer = null;
// 正在写库的新标签行（防连点）与失败提示
const kindBusy = ref(new Set());
const kindError = ref(false);
let kindErrorTimer = null;

const itemName = computed(() => tagsStore.editingItem?.name || "");
const currentTags = computed(() =>
  Array.from(selected.value).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"))
);
const availableTags = computed(() =>
  tagsStore.allTags
    .filter((t) => !selected.value.has(t.name))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"))
);
const filterQ = computed(() => existingFilter.value.trim().toLowerCase());
// 既受筛选影响、又排除已选中的标签：这就是标题里「可选 N」的口径
const filteredAvailableTags = computed(() =>
  filterQ.value
    ? availableTags.value.filter((t) => t.name.toLowerCase().includes(filterQ.value))
    : availableTags.value
);
// 筛选命中的全部标签（含已选中），用于区分「没有匹配」与「匹配的都已在当前条目上」
const matchedExisting = computed(() =>
  filterQ.value
    ? tagsStore.allTags.filter((t) => t.name.toLowerCase().includes(filterQ.value))
    : []
);
// 只列仍在本条目上的新标签；移除后对应行同一次渲染内消失
const activeNewTags = computed(() =>
  Object.keys(newKinds.value).filter((name) => selected.value.has(name))
);

// 大小写不敏感命中库内标签。库里若遗留了仅大小写不同的多枚，优先已在当前条目上的，
// 其次条目数大的，最后取词表里靠前的——不做合并/迁移。
const findLibraryTag = (name) => {
  const lower = name.toLowerCase();
  const hits = tagsStore.allTags.filter((t) => t.name.toLowerCase() === lower);
  if (!hits.length) return null;
  const inCurrent = hits.find((t) => selected.value.has(t.name));
  if (inCurrent) return inCurrent;
  return hits.reduce((best, t) => (t.count > best.count ? t : best), hits[0]);
};

const loadCurrent = async () => {
  if (!tagsStore.editingItem?.pathKey) return;
  try {
    const res = await invoke("get_item_tags", { pathKey: tagsStore.editingItem.pathKey });
    selected.value = new Set((res || []).map((t) => t.name));
  } catch (error) {
    console.error("TAGS-LOAD-ITEM-FAIL", error);
  }
};

const clearExistingHint = () => {
  if (existingHintTimer) {
    clearTimeout(existingHintTimer);
    existingHintTimer = null;
  }
  existingHint.value = "";
};

const showExistingHint = (text) => {
  clearExistingHint();
  existingHint.value = text;
  existingHintTimer = setTimeout(() => {
    existingHint.value = "";
    existingHintTimer = null;
  }, 2400);
};

const showKindError = () => {
  kindError.value = true;
  if (kindErrorTimer) clearTimeout(kindErrorTimer);
  kindErrorTimer = setTimeout(() => {
    kindError.value = false;
    kindErrorTimer = null;
  }, 2400);
};

const clearExistingFilter = () => {
  existingFilter.value = "";
  existingFilterInput.value?.focus();
};

watch(
  () => tagsStore.editorOpen,
  (open) => {
    errorMsg.value = "";
    if (open) {
      selected.value = new Set();
      input.value = "";
      newKinds.value = {};
      existingFilter.value = "";
      clearExistingHint();
      loadCurrent();
    }
  },
  { immediate: true }
);

// 点选新标签类型：立即入库（该标签此前已随回车保存过，不能只改高亮）。
// 显式接收标签名：一次新增多枚时每行各自可改。
const setNewTagKind = async (name, kind) => {
  if (!name || newKinds.value[name] === kind) return;
  const prev = newKinds.value[name];
  newKinds.value = { ...newKinds.value, [name]: kind };
  const tag = findLibraryTag(name);
  if (!tag) return;
  kindBusy.value = new Set(kindBusy.value).add(name);
  try {
    await tagsStore.setTagKind(tag.id, kind);
  } catch (error) {
    console.error("TAGS-NEW-KIND-SET-FAIL", error);
    // 写库失败把高亮退回上一值，避免界面与库不一致
    newKinds.value = { ...newKinds.value, [name]: prev };
    showKindError();
  } finally {
    const busy = new Set(kindBusy.value);
    busy.delete(name);
    kindBusy.value = busy;
  }
};

// 保存后给「本会话新增的标签」补写类型（库内 kind 还是空才写，兜底）
const applyNewKinds = async (names) => {
  const entries = Object.entries(newKinds.value);
  if (!entries.length) return;
  for (const [name, kind] of entries) {
    if (!kind || !names.includes(name)) continue;
    const tag = findLibraryTag(name);
    if (tag && !tag.kind) {
      try {
        await tagsStore.setTagKind(tag.id, kind);
      } catch (error) {
        console.error("TAGS-NEW-KIND-FAIL", error);
      }
    }
  }
};

const save = async (set) => {
  saving.value = true;
  errorMsg.value = "";
  try {
    await tagsStore.saveTags(Array.from(set));
    await applyNewKinds(Array.from(set));
  } catch (error) {
    // 保存失败回读当前库内状态，避免界面与库不一致
    console.error("TAGS-SAVE-RELOAD", error);
    errorMsg.value = "保存失败，请重试";
    loadCurrent();
  } finally {
    saving.value = false;
  }
};

const toggle = async (name) => {
  const next = new Set(selected.value);
  if (next.has(name)) {
    next.delete(name);
    // 离开当前条目的新标签不再可写类型：同一次点击清掉它的类型行
    if (newKinds.value[name] !== undefined) {
      const rest = { ...newKinds.value };
      delete rest[name];
      newKinds.value = rest;
    }
  } else {
    next.add(name);
  }
  selected.value = next;
  await save(next);
};

const addNew = async () => {
  const name = input.value.trim().replace(/\s+/g, " ");
  if (!name) return;
  input.value = "";
  clearExistingHint();
  const next = new Set(selected.value);
  // 大小写不敏感命中库内标签：用库内拼写加入，不产生第二枚 chip、不进「新标签类型」流程
  const hit = findLibraryTag(name);
  if (hit) {
    if (next.has(hit.name)) {
      showExistingHint(`「${hit.name}」已在当前标签中`);
      return; // 已在当前条目上，无变化也不发保存请求
    }
    next.add(hit.name);
    selected.value = next;
    showExistingHint(`已存在「${hit.name}」，已加入当前标签`);
    await save(next);
    return;
  }
  // 全新标签：按当前条目标题推荐类型（括注→作者 / 标题正文→角色 / 题材词库→题材）
  newKinds.value = {
    ...newKinds.value,
    [name]: inferTagKindFromTitle(name, itemName.value),
  };
  next.add(name);
  selected.value = next;
  await save(next);
};

const onInputKeydown = (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    addNew();
  }
};

const chipStyle = (name) => {
  const c = tagColor(name);
  return { color: c, background: hexToRgba(c, 0.12), borderColor: hexToRgba(c, 0.45) };
};
</script>

<template>
  <Teleport to="body">
    <transition name="tag-fade">
      <div v-if="tagsStore.editorOpen" class="tag-overlay" @mousedown.self="tagsStore.closeEditor()">
        <div class="tag-panel">
          <header class="tag-head">
            <div class="tag-head-ico"><Icon id="tag" :size="18" /></div>
            <div class="tag-head-txt">
              <div class="tag-title">编辑标签</div>
              <div class="tag-sub">{{ itemName }}</div>
            </div>
            <button class="tag-close" title="关闭" @click="tagsStore.closeEditor()">
              <Icon id="x" :size="16" />
            </button>
          </header>

          <div class="tag-current">
            <button
              v-for="t in currentTags"
              :key="t"
              class="tag-chip"
              :style="chipStyle(t)"
              @click="toggle(t)"
            >
              {{ t }}
              <Icon id="x" :size="11" class="tag-chip-x" />
            </button>
            <span v-if="!currentTags.length" class="tag-empty">还没有标签，点下方标签或输入添加</span>
          </div>

          <div class="tag-add">
            <input
              v-model="input"
              class="tag-input"
              placeholder="输入新标签，回车添加"
              spellcheck="false"
              @input="clearExistingHint"
              @keydown="onInputKeydown"
            />
            <button class="tag-add-btn" :disabled="!input.trim()" title="添加" @click="addNew">
              <Icon id="plus" :size="15" />
            </button>
          </div>

          <div class="tag-hint-slot" role="status" aria-live="polite">
            <span v-if="existingHint" class="tag-hint mono">{{ existingHint }}</span>
          </div>

          <div v-if="activeNewTags.length" class="tag-newkind">
            <div class="tag-newkind-head">
              <span class="tag-newkind-title mono">本次新增 · 类型</span>
              <span class="tag-newkind-hint mono" :class="{ 'is-error': kindError }">
                {{ kindError ? "类型保存失败，请重试" : "已按标题推荐，可改" }}
              </span>
            </div>
            <div v-for="name in activeNewTags" :key="name" class="tag-newkind-row">
              <span class="tag-newkind-name" :style="{ color: tagColor(name) }">{{ name }}</span>
              <div class="tag-newkind-opts">
                <button
                  v-for="k in TAG_KINDS"
                  :key="k.value || 'none'"
                  type="button"
                  class="tag-kind-opt"
                  :class="{ active: newKinds[name] === k.value }"
                  :disabled="kindBusy.has(name)"
                  @click="setNewTagKind(name, k.value)"
                >
                  {{ k.label }}
                </button>
              </div>
            </div>
          </div>

          <div v-if="tagsStore.allTags.length" class="tag-existing">
            <div class="tag-existing-head">
              <span class="tag-existing-title mono">全部标签</span>
              <span class="tag-existing-count mono">
                可选 {{ filteredAvailableTags.length }} / 全部 {{ tagsStore.allTags.length }}
              </span>
            </div>
            <div v-if="availableTags.length" class="tag-existing-filter">
              <Icon id="filter" :size="12" class="tag-existing-filter-ico" />
              <input
                ref="existingFilterInput"
                v-model="existingFilter"
                class="tag-existing-filter-input mono"
                placeholder="筛选已有标签"
                aria-label="筛选已有标签"
                spellcheck="false"
                @keydown.esc="clearExistingFilter"
              />
              <button
                v-if="existingFilter"
                type="button"
                class="tag-existing-filter-clear"
                title="清除筛选"
                aria-label="清除筛选"
                @click="clearExistingFilter"
              >
                <Icon id="x" :size="11" />
              </button>
            </div>
            <div v-if="!availableTags.length" class="tag-existing-empty">
              全部标签都已在当前条目上
            </div>
            <div v-else-if="!filteredAvailableTags.length" class="tag-existing-empty">
              <template v-if="matchedExisting.length">匹配的标签都已在当前条目上</template>
              <template v-else>
                没有匹配「{{ existingFilter.trim() }}」的标签
                <button type="button" class="tag-existing-empty-clear" @click="clearExistingFilter">
                  清除筛选
                </button>
              </template>
            </div>
            <div v-else class="tag-existing-list">
              <button
                v-for="t in filteredAvailableTags"
                :key="t.id"
                class="tag-chip tag-chip--ghost"
                :style="{ color: tagColor(t.name) }"
                @click="toggle(t.name)"
              >
                {{ t.name }}
                <span class="tag-count mono">{{ t.count }}</span>
              </button>
            </div>
          </div>

          <div v-if="errorMsg" class="tag-error">{{ errorMsg }}</div>

          <footer class="tag-foot">
            <span v-if="saving" class="tag-saving mono">保存中…</span>
            <button class="tag-done" @click="tagsStore.closeEditor()">完成</button>
          </footer>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped lang="scss">
.tag-overlay {
  position: fixed;
  inset: 0;
  z-index: 9990;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(6px);
  padding: 20px;
}

.tag-panel {
  width: min(460px, 92vw);
  max-height: min(620px, 86vh);
  overflow-y: auto;
  scrollbar-width: none;
  &::-webkit-scrollbar {
    display: none;
  }
  border-radius: 18px;
  border: 1px solid var(--line-strong);
  background: var(--panel-solid);
  box-shadow: var(--shadow-2);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.tag-head {
  display: flex;
  align-items: center;
  gap: 12px;

  .tag-head-ico {
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border-radius: 12px;
    background: var(--accent-soft);
    color: var(--accent);
  }

  .tag-head-txt {
    flex: 1;
    min-width: 0;
  }

  .tag-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--text-1);
  }

  .tag-sub {
    margin-top: 3px;
    font-size: 12px;
    color: var(--text-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tag-close {
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--text-3);
    cursor: pointer;
    transition: all 0.2s;

    &:hover {
      background: var(--bg-3);
      color: var(--text-1);
    }
  }
}

.tag-current {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 34px;
  align-items: center;

  .tag-empty {
    font-size: 12.5px;
    color: var(--text-3);
  }
}

.tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 12.5px;
  cursor: pointer;
  transition: transform 0.2s var(--ease-out), filter 0.2s;

  &:hover {
    transform: translateY(-1px);
    filter: brightness(1.08);
  }

  &--ghost {
    background: var(--bg-2);
    border: 1px dashed var(--line);
    color: var(--text-2);

    &:hover {
      border-style: solid;
    }
  }

  .tag-chip-x {
    opacity: 0.65;
  }

  .tag-count {
    font-size: 10px;
    opacity: 0.75;
  }
}

.tag-add {
  display: flex;
  gap: 8px;

  .tag-input {
    flex: 1;
    height: 38px;
    padding: 0 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg-2);
    color: var(--text-1);
    font-size: 13.5px;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s;

    &:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-soft);
    }

    &::placeholder {
      color: var(--text-3);
    }
  }

  .tag-add-btn {
    width: 38px;
    height: 38px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    border: none;
    border-radius: 10px;
    background: var(--accent-grad);
    color: #fff;
    cursor: pointer;
    transition: transform 0.2s var(--ease-out), opacity 0.2s;

    &:hover {
      transform: translateY(-1px);
    }

    &:disabled {
      opacity: 0.45;
      cursor: default;
      transform: none;
    }
  }
}

/* 新标签类型：本次新增的每一枚仍在本条目上的标签各占一行 */
.tag-newkind {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 10px;
  background: var(--accent-soft);
  border: 1px dashed color-mix(in srgb, var(--accent) 35%, transparent);
}

.tag-newkind-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tag-newkind-title {
  font-size: 10px;
  letter-spacing: 0.16em;
  color: var(--text-2);
  white-space: nowrap;
}

.tag-newkind-hint {
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--text-3);
  white-space: nowrap;

  &.is-error {
    color: var(--accent);
  }
}

.tag-newkind-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tag-newkind-name {
  flex: 0 1 140px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
}

.tag-newkind-opts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.tag-kind-opt {
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--bg-2);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  transition: all 0.18s var(--ease-out);

  &.active {
    background: var(--accent-grad);
    border-color: transparent;
    color: #fff;
    font-weight: 600;
  }

  &:hover:not(.active) {
    border-color: var(--accent);
    color: var(--accent);
  }

  &:disabled {
    cursor: default;
    opacity: 0.55;
  }
}

/* 大小写命中已有标签时的中性提示：预留一行高度，不改变弹窗布局 */
.tag-hint-slot {
  min-height: 15px;
  font-size: 11px;
  color: var(--text-3);
  line-height: 15px;
}

.tag-existing {
  display: flex;
  flex-direction: column;
  gap: 10px;

  .tag-existing-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .tag-existing-title {
    font-size: 10px;
    letter-spacing: 0.2em;
    color: var(--text-3);
    text-transform: uppercase;
  }

  .tag-existing-count {
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--text-3);
    white-space: nowrap;
  }

  .tag-existing-filter {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--bg-2);

    .tag-existing-filter-ico {
      flex-shrink: 0;
      color: var(--text-3);
    }

    .tag-existing-filter-input {
      flex: 1;
      min-width: 0;
      height: 100%;
      border: none;
      outline: none;
      background: transparent;
      color: var(--text-1);
      font-size: 12px;

      &::placeholder {
        color: var(--text-3);
      }
    }

    .tag-existing-filter-clear {
      display: grid;
      place-items: center;
      width: 20px;
      height: 20px;
      flex-shrink: 0;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--text-3);
      cursor: pointer;

      &:hover {
        color: var(--text-1);
        background: var(--bg-3);
      }
    }
  }

  .tag-existing-empty {
    font-size: 12px;
    color: var(--text-3);
    padding: 6px 2px;

    .tag-existing-empty-clear {
      margin-left: 6px;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--accent);
      font-size: 12px;
      cursor: pointer;

      &:hover {
        text-decoration: underline;
      }
    }
  }

  /* 列表自身滚动，避免长列表把筛选框滚出视野 */
  .tag-existing-list {
    display: flex;
    flex-wrap: wrap;
    align-content: flex-start;
    gap: 8px;
    max-height: 320px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
}

@media (max-width: 480px) {
  .tag-existing .tag-existing-list {
    max-height: min(38vh, 320px);
  }
}

.tag-error {
  font-size: 12px;
  color: var(--accent);
}

.tag-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 2px;

  .tag-saving {
    font-size: 11px;
    color: var(--text-3);
  }

  .tag-done {
    min-height: 36px;
    padding: 0 20px;
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    background: var(--bg-2);
    color: var(--text-1);
    font-size: 13.5px;
    cursor: pointer;
    transition: border-color 0.2s, color 0.2s, transform 0.2s var(--ease-out);

    &:hover {
      border-color: var(--accent);
      color: var(--accent);
      transform: translateY(-1px);
    }
  }
}

.tag-fade-enter-active,
.tag-fade-leave-active {
  transition: opacity 0.18s var(--ease-out);
}

.tag-fade-enter-from,
.tag-fade-leave-to {
  opacity: 0;
}

@media (max-width: 480px) {
  .tag-panel {
    padding: 16px;
  }
}
</style>
