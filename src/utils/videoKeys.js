// 播放页键盘层：桌面快捷键，以及「按住右方向键」这条桌面版长按加速路径。
//
// 它与触屏手势共用同一对 begin/endPressSpeed；keyup 在窗口失焦时收不到，自带兜底
// 恢复。本模块只处理按键语义，播放动作全部经注入的回调。

const NO_BOOST = false;

/**
 * @param seekSeconds getter，左右键的步进秒数（用户在设置里可调）
 * @param togglePause 切换暂停
 * @param seekBy      相对跳转
 * @param adjustVolume 相对调音量
 * @param toggleMute  静音切换
 * @param prev        上一个
 * @param next        下一个
 * @param toggleFullscreen 全屏切换
 * @param closePanels 关闭所有浮层（播放列表/音量/倍速），返回是否真的关了
 * @param beginPressSpeed 长按加速开始（与触屏手势共用）
 * @param endPressSpeed   长按加速结束
 * @param longPressMs     按住多久算长按
 */
export const usePlayerKeys = ({
  seekSeconds,
  togglePause,
  seekBy,
  adjustVolume,
  toggleMute,
  prev,
  next,
  toggleFullscreen,
  closePanels,
  beginPressSpeed,
  endPressSpeed,
  longPressMs,
}) => {
  let keyHoldTimer = null;
  let keyHoldBoosted = NO_BOOST;

  const clearKeyHold = () => {
    clearTimeout(keyHoldTimer);
    keyHoldTimer = null;
  };

  // 输入框内不抢占按键：搜索框、标签重命名等控件要能正常打字。
  // 只认文本类输入：播放页的时间/音量是 range 控件，点过一次就会拿走焦点，
  // 若把整个 <input> 都算成输入框，空格与方向键会退回 range 的 0.1 秒微调。
  const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "number", "password", "tel", "url"]);
  const isEditableTarget = (e) => {
    const el = e.target;
    const tag = (el?.tagName || "").toLowerCase();
    if (tag === "textarea" || el?.isContentEditable) return true;
    if (tag !== "input") return false;
    return TEXT_INPUT_TYPES.has(String(el.type || "text").toLowerCase());
  };

  const onKey = (e) => {
    if (isEditableTarget(e)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.code) {
      case "Space":
      case "KeyK":
        e.preventDefault();
        togglePause();
        break;
      case "ArrowLeft":
      case "KeyJ":
        e.preventDefault();
        seekBy(-seekSeconds());
        break;
      case "ArrowRight":
        e.preventDefault();
        // 按住会持续触发 keydown，重复事件不能重启计时器。
        if (e.repeat) break;
        clearKeyHold();
        keyHoldBoosted = NO_BOOST;
        keyHoldTimer = setTimeout(() => {
          keyHoldTimer = null;
          keyHoldBoosted = true;
          beginPressSpeed();
        }, longPressMs);
        break;
      case "KeyL":
        e.preventDefault();
        seekBy(seekSeconds());
        break;
      case "ArrowUp":
        e.preventDefault();
        adjustVolume(5);
        break;
      case "ArrowDown":
        e.preventDefault();
        adjustVolume(-5);
        break;
      case "PageUp":
      case "KeyP":
        e.preventDefault();
        prev();
        break;
      case "PageDown":
      case "KeyN":
        e.preventDefault();
        next();
        break;
      case "KeyM":
        e.preventDefault();
        toggleMute();
        break;
      case "KeyF":
        e.preventDefault();
        toggleFullscreen();
        break;
      case "Escape":
        // 浮层优先于全屏：Esc 先收面板，再退全屏。
        if (closePanels()) break;
        toggleFullscreen();
        break;
    }
  };

  // 右方向键松开：提速过就只恢复倍速，没提速过才算一次快进。
  const onKeyUp = (e) => {
    if (e.code !== "ArrowRight") return;
    const boosted = keyHoldBoosted;
    clearKeyHold();
    keyHoldBoosted = NO_BOOST;
    if (boosted) {
      endPressSpeed();
      return;
    }
    if (isEditableTarget(e)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    seekBy(seekSeconds());
  };

  // 切走窗口时 keyup 收不到，必须兜底恢复，否则倍速会一直停在加速档。
  const onWindowBlur = () => {
    clearKeyHold();
    if (!keyHoldBoosted) return;
    keyHoldBoosted = NO_BOOST;
    endPressSpeed();
  };

  const dispose = () => {
    clearKeyHold();
    keyHoldBoosted = NO_BOOST;
  };

  return { onKey, onKeyUp, onWindowBlur, dispose };
};
