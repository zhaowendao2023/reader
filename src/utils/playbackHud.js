// 播放页 HUD 浮层：倍速 / 亮度 / 音量 / 进退与进度预览的展示状态。
//
// 从 VideoPlayer.vue 抽出：手势层、键盘层和播放会话三方都要往 HUD 写字，
// 挤在一个 SFC 里时每个调用点都得同时改 7 个响应式字段和一个淡出计时器。
// 本模块只负责「显示什么、什么时候消失」，播放状态与平台命令仍归会话层。
import { reactive } from "vue";

// 一次性 HUD（亮度/音量/快进快退）的滞留时间：够看清数值，又不至于挡画面。
const HUD_HIDE_MS = 900;

export const usePlaybackHud = () => {
  const playbackHud = reactive({
    visible: false,
    type: "seek",
    side: "center",
    icon: "",
    primary: "",
    secondary: "",
    // 0-100，有值时才画胶囊底部的进度条（亮度/音量/进度预览）。
    value: null,
    hideTimer: null,
  });

  /**
   * @param hold 持续显示（长按倍速、跟手进度预览），由调用方自己 hide
   */
  const show = ({ type, side = "center", icon = "", primary, secondary = "", value = null, hold = false }) => {
    playbackHud.type = type;
    playbackHud.side = side;
    playbackHud.icon = icon;
    playbackHud.primary = primary;
    playbackHud.secondary = secondary;
    playbackHud.value = value;
    playbackHud.visible = true;
    clearTimeout(playbackHud.hideTimer);
    if (!hold) {
      playbackHud.hideTimer = setTimeout(() => {
        playbackHud.visible = false;
      }, HUD_HIDE_MS);
    }
  };

  const hide = () => {
    clearTimeout(playbackHud.hideTimer);
    playbackHud.visible = false;
  };

  return { playbackHud, show, hide };
};
