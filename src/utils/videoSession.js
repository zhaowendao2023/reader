// 视频播放会话：命令层（mpv_* / video_*）+ 轮询 + 进度续播 + 音量/倍速状态。
//
// 只与平台后端对话，不碰 DOM：HUD 展示、控制栏唤醒、舞台矩形等视图行为均由调用方
// 以回调注入。播放时序（续播、自动续集、倍速串行）改在这里，不散回 SFC。
import { computed, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { readDir } from "@tauri-apps/plugin-fs";
import { VIDEO_EXTS, extOf, joinPath } from "./media";
import { dirCache, mediaDirKey, enqueueCover } from "../store/browserCache";
import { canonKey, itemId } from "./itemKey";
import { getVideoProgressEntry, getVideoProgressMap, setVideoProgress } from "./progress";
import { VIDEO_PLAYBACK_SPEEDS } from "../store/settings";

// 档位只在设置模块里定义一次，这里转发给视图层；两边各存一份会随升级漂移。
export const SPEED_OPTIONS = VIDEO_PLAYBACK_SPEEDS;

const RESUME_MIN_SECONDS = 5;
const RESUME_END_GUARD_SECONDS = 10;
const SAVE_DELTA_SECONDS = 2;

export const fmt = (seconds) => {
  if (!Number.isFinite(seconds)) return "0:00";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/**
 * @param vcmd            命令名映射（Android: video_*, 桌面: mpv_*）
 * @param rect            舞台在屏幕上的像素矩形（播放器窗口定位用）
 * @param route           当前路由 query（playlist/dir/path）
 * @param hud             { show, hide } 播放 HUD
 * @param pokeChrome      唤醒控制栏
 * @param isLongPressing  长按临时倍速是否进行中（轮询不覆盖倍速显示）
 * @param speedSetting    持久化的默认倍速（getter）
 * @param saveSpeedSetting 记住用户选择的倍速
 * @param onResumed       续播落地后的通知（视图层据此提示「已续播到 …」）
 */
export const useVideoSession = ({
  vcmd,
  rect,
  route = { query: {} },
  hud,
  pokeChrome,
  isLongPressing = () => false,
  speedSetting = () => 1,
  saveSpeedSetting = () => {},
  onResumed = () => {},
}) => {
  const currentFile = ref("");
  const files = ref([]);
  const index = ref(0);
  const state = ref(null);
  const error = ref("");
  const loading = ref(true);
  const volume = ref(100);
  const playbackSpeed = ref(SPEED_OPTIONS.includes(speedSetting()) ? speedSetting() : 1);

  let alive = true;
  let wasPlaying = false;
  let volumeSynced = false;
  let volumeTimer = null;
  let lastNonZeroVolume = 100;
  let speedCommandChain = Promise.resolve(1);
  let resumeAt = null;
  let resumeFor = null;
  let lastSavedItem = null;
  let lastSavedPos = null;

  const isPlaylist = computed(() => route.query.playlist === "1");
  const volumeIcon = computed(() =>
    volume.value === 0 ? "volume-x" : volume.value < 50 ? "volume-1" : "volume-2"
  );
  const speedLabel = computed(() => `${Number(playbackSpeed.value).toFixed(2).replace(/\.00$/, "").replace(/0$/, "")}×`);

  const itemIdOf = (path) => itemId(path);

  // 失败一律「日志留原文、界面给中文短句」：后端抛的是 mpv/ExoPlayer 的技术串
  // （load libmpv failed / mpv error -13…），直接铺到界面上既看不懂，也会挤坏控制栏。
  const reportFailure = (copy, cause) => {
    console.error(`[video] ${copy}`, cause);
    error.value = copy;
  };

  // 播放列表行要显示「已看到哪」：进度与条目 id 在 loadPlaylist 时批量取一次，
  // 之后只更新当前行，不为每 2 秒的保存重查整张表。
  const syncWatched = (id, position) => {
    const hit = files.value.find((f) => f.id === id);
    if (hit) hit.position = position;
  };

  const currentStateMatches = (s) => {
    if (!s || typeof s.path !== "string" || !s.path) return false;
    return canonKey(s.path) === canonKey(currentFile.value);
  };

  const saveNow = async () => {
    const s = state.value;
    const path = currentFile.value;
    if (!path || !s || !currentStateMatches(s)) return;
    if (!s.duration || !Number.isFinite(s.position) || s.position <= 0) return;
    const id = await itemIdOf(path);
    if (lastSavedItem === id && lastSavedPos != null && Math.abs(s.position - lastSavedPos) < SAVE_DELTA_SECONDS) return;
    lastSavedItem = id;
    lastSavedPos = s.position;
    await setVideoProgress(id, s.position);
    syncWatched(id, s.position);
  };

  // 串行倍速命令，保证“长按刚触发就松手”时恢复命令一定最后执行。
  // 上限与后端 set_speed 的 clamp 保持一致，改一处必须同步另一处。
  const SPEED_MIN = 0.5;
  const SPEED_MAX = 3;
  const invokeSpeed = (speed) => {
    const target = Math.max(SPEED_MIN, Math.min(SPEED_MAX, Number(speed) || 1));
    const task = speedCommandChain
      .catch(() => 1)
      .then(() => invoke(vcmd("set_speed"), { id: 0, speed: target }))
      .then((actual) => Math.max(SPEED_MIN, Math.min(SPEED_MAX, Number(actual) || target)));
    speedCommandChain = task;
    return task;
  };

  const play = async (path) => {
    try {
      wasPlaying = false;
      lastSavedItem = null;
      lastSavedPos = null;
      const id = await itemIdOf(path);
      const record = await getVideoProgressEntry(id);
      resumeAt = record && record.position >= RESUME_MIN_SECONDS ? record.position : null;
      resumeFor = resumeAt != null ? path : null;
      await invoke(vcmd("play"), { id: 0, path, ...rect() });
      currentFile.value = path;
      error.value = "";
      try {
        playbackSpeed.value = await invokeSpeed(speedSetting());
      } catch (speedError) {
        playbackSpeed.value = 1;
        reportFailure("倍速切换失败", speedError);
      }
    } catch (e) {
      resumeAt = null;
      resumeFor = null;
      reportFailure("无法播放这个文件", e);
    }
  };

  // 显式设置暂停态。双击需要「撤销首击」时必须按目标值设定：
  // 连续两次 toggle 会读到同一份状态快照，抵消不掉。
  const setPaused = async (paused) => {
    if (!state.value) return;
    try {
      await invoke(vcmd("pause"), { id: 0, paused });
      state.value = { ...state.value, paused };
      hud.show({
        type: "transport",
        icon: paused ? "pause" : "play",
        primary: paused ? "已暂停" : "继续播放",
      });
      void saveNow();
    } catch (e) {
      reportFailure("播放控制失败", e);
    }
    pokeChrome();
  };

  const togglePause = async () => {
    if (!state.value) return;
    await setPaused(!state.value.paused);
  };

  // 任意显式跳转都会取消待生效的续播位置，否则轮询会把用户刚拖到的位置又拽回去。
  const seekTo = async (seconds) => {
    resumeAt = null;
    resumeFor = null;
    const duration = Number(state.value?.duration) || 0;
    const target = duration > 0
      ? Math.max(0, Math.min(duration, Number(seconds) || 0))
      : Math.max(0, Number(seconds) || 0);
    try {
      await invoke(vcmd("seek"), { id: 0, seconds: target });
      if (state.value) state.value = { ...state.value, position: target };
      return target;
    } catch (e) {
      reportFailure("跳转失败", e);
      return null;
    }
  };

  const seekBy = async (delta) => {
    const duration = Number(state.value?.duration) || 0;
    if (duration <= 0) return;
    const base = state.value?.position ?? 0;
    const target = Math.max(0, Math.min(duration, base + delta));
    const applied = await seekTo(target);
    if (applied == null) return;
    hud.show({
      type: "seek",
      icon: delta < 0 ? "skip-back" : "skip-forward",
      primary: `${delta < 0 ? "快退" : "快进"} ${Math.abs(delta)} 秒`,
      secondary: `${fmt(target)} / ${fmt(duration)}`,
    });
    pokeChrome();
  };

  const playIndex = async (nextIndex) => {
    if (!files.value.length) return;
    await saveNow();
    index.value = (nextIndex + files.value.length) % files.value.length;
    await play(files.value[index.value].path);
  };

  const next = () => playIndex(index.value + 1);
  const prev = () => playIndex(index.value - 1);

  const loadPlaylist = async (dirPath) => {
    // 复用模块级 dirCache（与 MediaViewer 同一命名空间 key）：
    // 播放器生命周期内最多 readDir 一次，重复进入同一目录不再整目录重读。
    const ck = mediaDirKey(dirPath);
    let raw = dirCache.get(ck);
    if (!raw) {
      raw = await readDir(dirPath);
      dirCache.set(ck, raw);
    }
    const list = raw
      .filter((e) => e.isFile && VIDEO_EXTS.includes(extOf(e.name)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .map((e) => ({ name: e.name, path: joinPath(dirPath, e.name) }));
    if (!list.length) {
      error.value = "文件夹里没有视频";
      return;
    }
    // 列表行缩略图：后台低优先级提取（先于进度查询发起，不阻塞面板打开）
    for (const f of list) enqueueCover(f.path, false, "video");
    // 行内「已看到哪」要进度与条目 id：一次批量取齐，saveNow 只更新当前行。
    const videoProgress = await getVideoProgressMap();
    const ids = await Promise.all(list.map((f) => itemIdOf(f.path)));
    files.value = list.map((f, i) => ({
      ...f,
      id: ids[i],
      position: videoProgress[ids[i]]?.position ?? 0,
    }));
    // 若传入的是具体文件，优先从它开始播放
    const single = route.query.path;
    const target = typeof single === "string" && single ? canonKey(single) : "";
    const explicitHit = target ? files.value.findIndex((f) => canonKey(f.path) === target) : -1;
    let start = 0;
    if (explicitHit >= 0) {
      start = explicitHit;
    } else {
      let bestIdx = -1;
      let bestTs = -1;
      for (let i = 0; i < files.value.length; i++) {
        const rec = videoProgress[ids[i]];
        if (rec && rec.ts > bestTs) {
          bestTs = rec.ts;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) start = bestIdx;
    }
    index.value = start;
    await play(files.value[start].path);
  };

  const loadPath = async (path) => {
    if (!path) {
      error.value = "缺少视频路径";
      loading.value = false;
      return;
    }
    loading.value = true;
    // 等两帧让 stage 完成布局，播放器窗口才能按真实矩形定位。
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      if (isPlaylist.value) {
        await loadPlaylist(path);
      } else {
        files.value = [];
        index.value = 0;
        await play(path);
      }
    } catch (e) {
      reportFailure("读取播放列表失败", e);
    } finally {
      loading.value = false;
    }
  };

  const poll = async () => {
    if (!alive) return;
    try {
      const s = await invoke(vcmd("get_state"), { id: 0 });
      state.value = s || null;
      if (s) {
        if (!isLongPressing() && Number.isFinite(Number(s.speed)) && Number(s.speed) > 0) {
          playbackSpeed.value = Number(s.speed);
        }
        if (s.playing && !s.paused) wasPlaying = true;
        if (
          resumeAt != null &&
          resumeFor === currentFile.value &&
          currentStateMatches(s) &&
          s.duration > 0 &&
          (s.playing || s.paused)
        ) {
          const target = resumeAt;
          resumeAt = null;
          resumeFor = null;
          if (target < s.duration - RESUME_END_GUARD_SECONDS) {
            // 续播要对用户可见，否则「刚才明明看到 12:30」会被当成播放器抽风。
            void seekTo(target).then((applied) => {
              if (applied != null) onResumed(applied);
            });
          }
        }
        if (currentStateMatches(s) && s.duration > 0 && Number.isFinite(s.position) && s.position > 0) {
          void saveNow();
        }
        // 一集播完自动续下一集（仅播放列表模式）
        if (wasPlaying && !s.playing && !s.paused && files.value.length > 1) {
          wasPlaying = false;
          await saveNow();
          next();
        }
      }
    } catch (e) {
      reportFailure("读取播放状态失败", e);
    }
  };

  const loadVolume = async () => {
    try {
      volume.value = await invoke(vcmd("get_volume"), { id: 0 });
      volumeSynced = true;
    } catch (e) {
      reportFailure("读取音量失败", e);
    }
  };

  const pushVolume = () => {
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => {
      invoke(vcmd("set_volume"), { id: 0, volume: volume.value }).catch((e) =>
        reportFailure("音量调节失败", e)
      );
    }, 30);
  };

  // 设置音量并同步 HUD：滑杆、滚轮、手势、静音四处入口共用，
  // 避免每个入口各写一遍「记非零值 + 推送 + 提示」。
  const applyVolume = (next, { primary, quiet = false } = {}) => {
    volume.value = Math.max(0, Math.min(100, Math.round(Number(next) || 0)));
    if (volume.value > 0) lastNonZeroVolume = volume.value;
    pushVolume();
    hud.show({
      type: "volume",
      side: "right",
      icon: volumeIcon.value,
      primary: primary ?? `音量 ${volume.value}`,
      value: volume.value,
    });
    // 手势滑动时只弹 HUD，不唤醒整个控制栏。
    if (!quiet) pokeChrome();
  };

  const onVolumeInput = (e) => applyVolume(e.target?.value);

  const adjustVolume = async (delta) => {
    if (!volumeSynced) await loadVolume();
    applyVolume(volume.value + delta);
  };

  const toggleMute = async () => {
    if (!volumeSynced) await loadVolume();
    if (volume.value > 0) {
      lastNonZeroVolume = volume.value;
      applyVolume(0, { primary: "已静音" });
    } else {
      applyVolume(Math.max(1, lastNonZeroVolume || 100));
    }
  };

  const setFixedSpeed = async (speed) => {
    const previous = playbackSpeed.value;
    try {
      const actual = await invokeSpeed(speed);
      playbackSpeed.value = actual;
      saveSpeedSetting(actual);
      hud.show({ type: "speed", primary: `${speedLabel.value} 播放` });
    } catch (e) {
      playbackSpeed.value = previous;
      reportFailure("倍速切换失败", e);
    }
    pokeChrome();
  };

  const loadFromQuery = () => {
    const dir = route.query.dir;
    const path = route.query.path;
    const target = typeof path === "string" && path
      ? (isPlaylist.value && typeof dir === "string" && dir ? dir : path)
      : "";
    return loadPath(target);
  };

  const dispose = () => {
    alive = false;
    clearTimeout(volumeTimer);
  };

  return {
    currentFile,
    files,
    index,
    state,
    error,
    loading,
    volume,
    playbackSpeed,
    volumeIcon,
    speedLabel,
    isPlaylist,
    loadFromQuery,
    loadPath,
    play,
    playIndex,
    next,
    prev,
    poll,
    togglePause,
    setPaused,
    seekTo,
    seekBy,
    saveNow,
    invokeSpeed,
    setFixedSpeed,
    loadVolume,
    pushVolume,
    applyVolume,
    onVolumeInput,
    adjustVolume,
    toggleMute,
    dispose,
  };
};
