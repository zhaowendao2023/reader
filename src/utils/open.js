// 条目打开路由的唯一入口：各页面都从这里进阅读/播放/看图/聚合页，不自己算 id、拼 query。
//
// item 可以是后端 ItemRow，也可以是页面节点（{ pathKey|key|path, name, kind, ext }）。
// options 承载页面差异：dir 目录上下文（视频/图片/图集页）；playlist 是否构建播放列表；
// back/q 返回来源页（"shelf" | "search" | "tags" …）与搜索词；from 文件浏览器来源目录。
import router from "../router/index";
import { canonKey, itemId } from "./itemKey";

// 后端 ItemRow 只有 pathKey；页面节点用 path/key。三者按优先级归一。
const pathOf = (item) => item.path || item.pathKey || item.key || "";

const backQuery = ({ back, q, scope } = {}) => ({
  ...(back ? { back } : {}),
  ...(q ? { q } : {}),
  ...(scope ? { scope } : {}),
});

const navTo = (path, query) => router.push({ path, query });

// 漫画 / 电子书 → 阅读器
export const openComic = async (item, { back, q, scope, from } = {}) => {
  const key = canonKey(pathOf(item));
  const id = await itemId(key);
  return navTo(`/reading/${id}`, {
    path: key,
    name: item.name,
    ext: item.ext || "",
    ...(from ? { from } : {}),
    ...backQuery({ back, q, scope }),
  });
};

// 视频 → 播放页。playlist=true 时播放页按 dir 构建列表。
export const openVideo = async (item, { dir, playlist = false, back, q, scope } = {}) => {
  const key = canonKey(pathOf(item));
  const id = await itemId(key);
  return navTo(`/video/${id}`, {
    ...(dir ? { dir } : {}),
    path: pathOf(item),
    name: item.name,
    ...(playlist ? { playlist: "1" } : {}),
    ...backQuery({ back, q, scope }),
  });
};

// 图片 → 看图器。图包/系列目录用 dir + path 列出并定位。
// 单张图片可与所在目录一起传：扫描结果里的文件条目没有 kind，只能靠调用方的 dir
// 告诉看图器「目录上下文在这里」，否则会把图片文件本身当成目录去 readDir。
export const openImage = async (item, { dir, back, q, scope } = {}) => {
  const key = canonKey(pathOf(item));
  const id = await itemId(key);
  const p = pathOf(item);
  const contextDir = dir || (item.kind === "image" ? "" : p);
  return navTo(`/media/${id}`, {
    path: p,
    ...(contextDir ? { dir: contextDir } : {}),
    name: item.name,
    ...backQuery({ back, q, scope }),
  });
};

// 图集 / 系列目录 → 聚合页
export const openMediaPack = async (item, { dir, back, q, scope } = {}) => {
  const key = canonKey(pathOf(item));
  const id = await itemId(key);
  return navTo(`/media-pack/${id}`, {
    dir: dir || pathOf(item),
    name: item.name,
    ...backQuery({ back, q, scope }),
  });
};

// 按节点 kind 分派，供「一个菜单/一次点击打开任意条目」的页面使用。
export const openLibraryItem = (item, options = {}) => {
  if (item.kind === "comic") return openComic(item, options);
  if (item.kind === "video") return openVideo(item, options);
  if (item.kind === "image") return openImage(item, options);
  return openMediaPack(item, options);
};

// 搜索结果/标签结果：单个视频/图片按父目录聚合，pack/group 进聚合页。
export const openSearchItem = (item, { back, q } = {}) => {
  const dir = item.parentPath || item.dir;
  return openLibraryItem(item, { back, q, dir: dir || undefined, playlist: true });
};
