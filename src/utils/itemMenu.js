/**
 * 条目右键/长按菜单的唯一构造入口：文案、图标与危险项样式只有一套。
 *
 * 各页面差异项统一走 options：
 *
 *   open        { icon, label?, onOpen } —— 不传则不出「打开」
 *   showTags    是否显示「编辑标签」；tagHidden 控制其禁用条件
 *   show        子集开关 { copy, reveal, delete, rating }，默认全开
 *   extra       插在「删除」之前的附加项（如收藏页的「取消收藏」）
 *   isDir       删除时是否按目录递归
 *   isAndroid   隐藏「在文件管理器中显示」
 *   actions     useItemActions() 返回的动作集合
 */
import {
  closeContextMenu,
  setMenuError,
  setRatingScore,
  showRatingPicker,
} from "./contextMenu";
import { formatStars } from "./rating";
import { useRatings } from "../store/ratings";

const openItem = (open) => ({
  id: "open",
  label: open.label || "打开",
  icon: open.icon || "play",
  onSelect: () => {
    closeContextMenu();
    open.onOpen();
  },
});

/** 条目的稳定身份：DB 主键是 sha256(path_key)，但页面节点上只有路径可用。 */
const keyOf = (item) => item.pathKey || item.key || item.path || "";

/**
 * 「评分」菜单项：点开后菜单就地换成五颗星（见 ContextMenu.vue 第三态）。
 *
 * 不复用 actions：评分只依赖 ratings store，不涉及文件系统与确认框，
 * 塞进 useItemActions 会让那个模块多背一个与本文件无关的 store。
 */
const ratingItem = (item) => {
  const ratings = useRatings();
  const key = keyOf(item);
  const score = ratings.scoreOf(key);
  return {
    id: "rating",
    label: score ? `评分 · ${formatStars(score)}` : "评分",
    icon: score ? "star-filled" : "star",
    // 刻意不关菜单：关掉就看不到星星了，这是本项与其它项唯一的区别。
    onSelect: () =>
      showRatingPicker({
        name: item.name,
        score,
        onPick: async (next) => {
          try {
            await ratings.setScore(key, next);
            // 面板不关：就地反映新分值，一次打开内可以继续改或清除。
            setRatingScore(next);
            setMenuError("");
          } catch (error) {
            // store 已回滚到旧值；保留面板并给出可重试的可见错误。
            console.error("RATING-SAVE-FAIL", error);
            setMenuError("评分保存失败，请重试");
          }
        },
      }),
  };
};

export const buildItemMenu = ({
  item,
  open = null,
  showTags = true,
  tagHidden = false,
  isAndroid = false,
  isDir = false,
  actions,
  extra = [],
  show = {},
  deleteLabel = "删除",
}) => {
  const { copyPath, editTags, revealPath, requestDelete } = actions;
  const visible = { copy: true, reveal: true, delete: true, rating: true, ...show };
  const items = [];

  if (open) items.push(openItem(open));
  if (visible.rating) items.push(ratingItem(item));
  if (visible.copy) {
    items.push({ id: "copy", label: "复制路径", icon: "book-copy", onSelect: () => copyPath(item) });
  }
  if (showTags) {
    items.push({ id: "tags", label: "编辑标签", icon: "tag", hidden: tagHidden, onSelect: () => editTags(item) });
  }
  if (visible.reveal) {
    items.push({
      id: "reveal",
      label: "在文件管理器中显示",
      icon: "folder-open",
      hidden: isAndroid,
      onSelect: () => revealPath(item),
    });
  }
  items.push(...extra);
  if (visible.delete) {
    items.push({ id: "delete", label: deleteLabel, icon: "trash", danger: true, onSelect: () => requestDelete(item, isDir) });
  }
  return items;
};
