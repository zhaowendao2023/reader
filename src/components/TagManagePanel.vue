<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useNotification } from "naive-ui";
import { useTags } from "../store/tags";
import { closeContextMenu, contextMenuState, openContextMenu } from "../utils/contextMenu";
import { tagColor } from "../utils/tagColor";
import { TAG_KINDS, TAG_KIND_ORDER, kindLabel } from "../utils/tagKind";
import Icon from "./Icon.vue";

// 独立的标签管理面板：状态从芯片里拿出来，芯片保持纯内容（名称/计数/勾选）。
// 面板按类型分组直接给出改名 / 改类型 / 删除，不再依赖 hover 或长按。
const props = defineProps({
  // 父组件的 kindOf：入库值优先，未固化时返回启发式推测值（仅用于「建议」标记）
  kindOf: { type: Function, required: true },
});
const emit = defineEmits(["close", "renamed", "kind-set", "delete-tag"]);

const tagsStore = useTags();
const notification = useNotification();

const dialogRef = ref(null);
const filterInput = ref(null);
const filterText = ref("");
const renamingId = ref(null);
const renameValue = ref("");

const query = computed(() => filterText.value.trim().toLowerCase());
const sortedTags = computed(() =>
  [...tagsStore.allTags].sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"))
);
const filteredTags = computed(() =>
  query.value
    ? sortedTags.value.filter((t) => t.name.toLowerCase().includes(query.value))
    : sortedTags.value
);

// 与索引页同一套分组顺序；未固化类型按父组件的推测值归组。
const groups = computed(() => {
  const list = TAG_KIND_ORDER.map((value) => ({ value, label: kindLabel(value), tags: [] }));
  for (const tag of filteredTags.value) {
    const kind = props.kindOf(tag) || "";
    const group = list.find((g) => g.value === kind) || list[list.length - 1];
    group.tags.push(tag);
  }
  return list.filter((g) => g.tags.length);
});

const suggestedKindOf = (tag) => (!tag.kind ? props.kindOf(tag) : "");

// 与索引页右键菜单一致的标记：显式写入为「当前」，推测值只作「建议」。
const kindMark = (tag, kind) => {
  if (tag.kind && tag.kind === kind.value) return "（当前）";
  if (!tag.kind && suggestedKindOf(tag) && suggestedKindOf(tag) === kind.value) return "（建议）";
  return "";
};

const clearFilter = () => {
  filterText.value = "";
  filterInput.value?.focus({ preventScroll: true });
};

const startRename = (tag) => {
  renamingId.value = tag.id;
  renameValue.value = tag.name;
  nextTick(() => {
    const input = dialogRef.value?.querySelector(".tm-rename-input");
    input?.focus({ preventScroll: true });
    input?.select();
  });
};

const cancelRename = () => {
  renamingId.value = null;
};

const commitRename = async () => {
  if (renamingId.value == null) return;
  const id = renamingId.value;
  const name = renameValue.value.trim().replace(/\s+/g, " ");
  renamingId.value = null;
  if (!name) return;
  const tag = tagsStore.allTags.find((t) => t.id === id);
  if (!tag || tag.name === name) return;
  try {
    await tagsStore.renameTag(id, name);
    emit("renamed", id, name);
  } catch (error) {
    console.error("TAGS-MANAGE-RENAME-FAIL", error);
    notification.error({
      title: "重命名失败",
      content: error?.message || "请检查标签名是否已被占用",
      duration: 2500,
    });
  }
};

const setKind = async (tag, kind) => {
  if (tag.kind === kind) return;
  try {
    await tagsStore.setTagKind(tag.id, kind);
    emit("kind-set", tag.id, kind);
  } catch (error) {
    console.error("TAGS-MANAGE-KIND-FAIL", error);
    notification.error({ title: "改类型失败", content: "请重试", duration: 2500 });
  }
};

const openKindMenu = (tag, event) => {
  const rect = event.currentTarget.getBoundingClientRect();
  openContextMenu({
    x: rect.left,
    y: rect.bottom + 4,
    trigger: event.currentTarget,
    items: TAG_KINDS.map((k) => ({
      id: `kind-${k.value || "none"}`,
      label: `类型 · ${k.label}${kindMark(tag, k)}`,
      icon: k.icon,
      onSelect: async () => {
        closeContextMenu();
        await setKind(tag, k.value);
      },
    })),
  });
};

const requestDelete = (tag, event) => emit("delete-tag", tag, event);

// Esc 只在没有就地菜单时关面板；菜单自己处理 Esc 并回焦到行内按钮。
// 捕获阶段挂在 window 上，先于 ContextMenu 的 document 监听判断。
const onWindowKeydown = (event) => {
  if (event.key !== "Escape") return;
  const target = event.target;
  if (target instanceof HTMLElement) {
    // 行内重命名与筛选输入各自处理 Esc（取消/清空）
    if (target.classList.contains("tm-rename-input")) return;
    if (target.classList.contains("tm-filter-input") && filterText.value) return;
  }
  if (contextMenuState.visible) return;
  event.preventDefault();
  event.stopPropagation();
  emit("close");
};

// 焦点在面板内循环（modal dialog）。
const onDialogKeydown = (event) => {
  if (event.key !== "Tab") return;
  const focusables = Array.from(
    dialogRef.value?.querySelectorAll("button:not([disabled]), input:not([disabled])") || []
  ).filter((el) => el.getClientRects().length);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !dialogRef.value?.contains(active)) {
      event.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    event.preventDefault();
    first.focus();
  }
};

onMounted(() => {
  nextTick(() => filterInput.value?.focus({ preventScroll: true }));
  window.addEventListener("keydown", onWindowKeydown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown, true);
});
</script>

<template>
  <Teleport to="body">
    <div class="tag-manage-layer" @mousedown.self="emit('close')">
      <section
        id="tag-manage-panel"
        ref="dialogRef"
        class="tag-manage-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tag-manage-title"
        @keydown="onDialogKeydown"
      >
        <header class="tm-head">
          <div class="tm-head-txt">
            <h2 id="tag-manage-title" class="tm-title">管理标签</h2>
            <p class="tm-sub mono">共 {{ tagsStore.allTags.length }} 枚 · 按类型分组</p>
          </div>
          <button type="button" class="tm-close" aria-label="关闭管理标签" @click="emit('close')">
            <Icon id="x" :size="16" />
          </button>
        </header>

        <div class="tm-filter">
          <Icon id="filter" :size="13" class="tm-filter-ico" />
          <input
            ref="filterInput"
            v-model="filterText"
            class="tm-filter-input mono"
            placeholder="筛选标签"
            aria-label="筛选标签"
            spellcheck="false"
            @keydown.esc.stop="filterText = ''"
          />
          <button
            v-if="filterText"
            type="button"
            class="tm-filter-clear"
            title="清除筛选"
            aria-label="清除筛选"
            @click="clearFilter"
          >
            <Icon id="x" :size="11" />
          </button>
        </div>

        <div class="tm-body">
          <div v-if="!filteredTags.length" class="tm-empty">
            <template v-if="tagsStore.allTags.length">
              <Icon id="search" :size="16" />
              <span>没有匹配的标签</span>
              <button type="button" class="tm-empty-clear" @click="clearFilter">清除筛选</button>
            </template>
            <template v-else>
              <p class="tm-empty-title">还没有任何标签</p>
              <p class="tm-empty-sub">
                在书架或搜索页对任意条目右键 / 长按，选择「编辑标签」，即可开始建立你的索引。
              </p>
            </template>
          </div>

          <section v-for="g in groups" :key="g.value" class="tm-group">
            <header class="tm-group-head">
              <span class="tm-group-label mono">{{ g.label }}</span>
              <span class="tm-group-count mono">{{ g.tags.length }}</span>
              <span class="tm-group-rule"></span>
            </header>

            <div
              v-for="tag in g.tags"
              :key="tag.id"
              class="tm-row"
              :class="{ 'is-zero': !tag.count }"
              :data-id="tag.id"
            >
              <span class="tm-dot" :style="{ '--c': tagColor(tag.name) }"></span>

              <input
                v-if="renamingId === tag.id"
                v-model="renameValue"
                class="tm-rename-input"
                aria-label="重命名标签"
                spellcheck="false"
                @focus="$event.target.select()"
                @keydown.enter.prevent="commitRename"
                @keydown.esc.stop.prevent="cancelRename"
                @blur="commitRename"
              />
              <span v-else class="tm-name" :title="tag.name">{{ tag.name }}</span>

              <span class="tm-count mono">{{ tag.count }}</span>

              <div v-if="renamingId !== tag.id" class="tm-actions">
                <button
                  type="button"
                  class="tm-act"
                  :aria-label="`重命名「${tag.name}」`"
                  :title="`重命名「${tag.name}」`"
                  @click="startRename(tag)"
                >
                  <Icon id="pencil" :size="13" />
                </button>
                <button
                  type="button"
                  class="tm-act"
                  :aria-label="`改类型「${tag.name}」`"
                  :title="`改类型「${tag.name}」`"
                  @click="openKindMenu(tag, $event)"
                >
                  <Icon id="tag" :size="13" />
                </button>
                <button
                  type="button"
                  class="tm-act tm-act--danger"
                  :aria-label="`删除标签「${tag.name}」`"
                  :title="`删除标签「${tag.name}」`"
                  @click="requestDelete(tag, $event)"
                >
                  <Icon id="trash" :size="13" />
                </button>
              </div>
            </div>
          </section>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped src="./TagManagePanel.css"></style>
