// 最近记录的视图模型：进度只按 id 存，条目信息来自 items 行，在这里合并。
// 范围跟随入口页：主界面=全部、漫画=书、影视图集=视频与图集。
import { canonKey } from "./itemKey";
import { kindOfRow } from "./libraryView";

export const RECENT_LIMIT = 200;
export const RECENT_VIDEO_MIN_SECONDS = 5;

export const recentScopeOf = (value) =>
  value === "comics" || value === "media" ? value : "all";

export const recentInScope = (row, scope) => {
  if (!row || row.kind === "favorite") return false;
  if (scope === "comics") return row.kind === "comic";
  if (scope === "media") return row.kind !== "comic";
  return true;
};

// 与 videoSession.fmt 同格式；那个模块带系统依赖，这里保持纯函数。
export const recentDuration = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

export const recentTypeLabel = (row) => {
  if (row.kind === "comic") {
    const ext = String(row.ext || "").toLowerCase();
    return ext === "epub" || ext === "mobi" ? "电子书" : "漫画";
  }
  if (row.kind === "video") return "视频";
  if (row.kind === "image") return "图片";
  if (row.kind === "group") return "系列";
  if (row.kind === "pack") {
    if (row.mediaType === "image") return "图集";
    if (row.mediaType === "video") return "影视";
  }
  return "媒体";
};

// 图包进度走 setProgress（page = 图片序号），所以包行的标签看 mediaType。
export const recentProgressLabel = (row, entry) => {
  const page = entry?.page;
  const position = entry?.position;
  if (row.kind === "video") {
    return position != null ? `看到 ${recentDuration(position)}` : "";
  }
  if (row.kind === "comic") {
    return page != null ? `第 ${page + 1} 页` : "";
  }
  if (row.kind === "image") {
    return position != null ? `第 ${Math.floor(position) + 1} 张` : "";
  }
  if (row.kind === "pack" || row.kind === "group") {
    if (row.mediaType === "image" && page != null) return `第 ${page + 1} 张`;
    if (position != null && Number(position) > 0) return `看到 ${recentDuration(position)}`;
  }
  return "";
};

export const recentCoverKind = (row) => {
  if (row.kind === "comic") return "comic";
  if (row.kind === "video" || row.kind === "image") return row.kind;
  return kindOfRow(row).kind;
};

const pad = (n) => String(n).padStart(2, "0");

export const recentTimeLabel = (ts, now = new Date()) => {
  const date = new Date(Number(ts) || 0);
  if (!ts || Number.isNaN(date.getTime())) return "";
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86400000);
  if (days === 0) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (days === 1) return "昨天";
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}-${date.getDate()}`;
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
};

export const buildRecentItems = (rows, progress, scope = "all") => {
  const byId = new Map((rows || []).map((row) => [row.id, row]));
  const items = [];

  for (const [id, entry] of Object.entries(progress || {})) {
    const row = byId.get(id);
    if (!recentInScope(row, scope)) continue;
    if (row.kind === "video" && !(Number(entry?.position) >= RECENT_VIDEO_MIN_SECONDS)) continue;
    if (entry?.page == null && entry?.position == null) continue;

    items.push({
      key: canonKey(row.pathKey),
      path: row.pathKey,
      name: row.name,
      ext: row.ext || "",
      kind: row.kind,
      mediaType: row.mediaType || "",
      parentPath: row.parentPath || "",
      coverKind: recentCoverKind(row),
      typeLabel: recentTypeLabel(row),
      progressLabel: recentProgressLabel(row, entry),
      ts: Number(entry.ts) || 0,
    });
  }

  return items.sort((a, b) => b.ts - a.ts).slice(0, RECENT_LIMIT);
};
