import { reactive } from "vue";
import router from "../router/index";

export const contextMenuState = reactive({
  visible: false,
  x: 0,
  y: 0,
  items: [],
  confirming: null, // { id, label, message, confirmLabel, onConfirm }
  // 第三态：原位换成一排星星。评分不做成一个菜单项跳弹窗，而是就地换内容，
  // 玩家右键 → 点星 → 完事，不离开当前屏。
  rating: null, // { name, score, onPick }
  // 打开菜单时聚焦/触发的单元格；关闭菜单后把焦点还给它（键盘与读屏用户）。
  trigger: null,
  busy: false,
  error: "",
});

export const openContextMenu = ({ x, y, items = [], trigger = null } = {}) => {
  contextMenuState.x = x;
  contextMenuState.y = y;
  contextMenuState.items = items.filter((item) => !item.hidden);
  contextMenuState.confirming = null;
  contextMenuState.rating = null;
  contextMenuState.trigger =
    trigger ||
    (document.activeElement instanceof Element && document.activeElement !== document.body
      ? document.activeElement
      : null);
  contextMenuState.busy = false;
  contextMenuState.error = "";
  contextMenuState.visible = true;
};

export const closeContextMenu = () => {
  contextMenuState.visible = false;
  contextMenuState.items = [];
  contextMenuState.confirming = null;
  contextMenuState.rating = null;
  contextMenuState.busy = false;
  contextMenuState.error = "";
};

export const requestConfirm = ({ id, label, message, confirmLabel = "确认", onConfirm }) => {
  contextMenuState.confirming = { id, label, message, confirmLabel, onConfirm };
  contextMenuState.rating = null;
  contextMenuState.busy = false;
  contextMenuState.error = "";
};

export const cancelConfirm = () => {
  contextMenuState.confirming = null;
  contextMenuState.busy = false;
  contextMenuState.error = "";
};

/**
 * 打开星级选择面板（菜单原位）。`onPick` 收到档位整数（0 = 清除）。
 *
 * 不在这里关菜单：面板本身要留在屏幕上等玩家点星。清除走同一个 onPick(0)，
 * 由调用方决定要不要顺手关菜单。
 */
export const showRatingPicker = ({ name, score = 0, onPick }) => {
  contextMenuState.rating = { name, score, onPick };
  contextMenuState.confirming = null;
  contextMenuState.busy = false;
  contextMenuState.error = "";
};

/** 选中后面板留在原地：把已存分值就地更新成刚写入的值。 */
export const setRatingScore = (score) => {
  if (contextMenuState.rating) contextMenuState.rating.score = Number(score) || 0;
};

export const closeRatingPicker = () => {
  contextMenuState.rating = null;
};

export const setMenuBusy = (busy) => {
  contextMenuState.busy = busy;
};

export const setMenuError = (error) => {
  contextMenuState.error = error;
};

// 空白区域右键/长按的通用菜单，桌面与移动端行为一致。
export const openGenericMenu = (x, y) => {
  openContextMenu({
    x,
    y,
    items: [
      {
        id: "back",
        label: "返回上一页",
        icon: "arrow-left",
        onSelect: () => {
          closeContextMenu();
          if (window.history.length > 1) router.back();
          else router.push("/");
        },
      },
      {
        id: "refresh",
        label: "刷新",
        icon: "refresh-cw",
        onSelect: () => {
          closeContextMenu();
          window.location.reload();
        },
      },
    ],
  });
};
