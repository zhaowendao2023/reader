import { describe, expect, test } from "vitest";
import { byName, extraOf, kindOfRow, nodeShape } from "../../src/utils/libraryView.js";

describe("库条目视图模型", () => {
  test("byName 按中文与数字排序（Vol 2 在 Vol 10 前）", () => {
    const list = [{ name: "Vol 10" }, { name: "Vol 2" }, { name: "α" }];
    expect([...list].sort(byName).map((x) => x.name)).toEqual(["Vol 2", "Vol 10", "α"]);
  });

  test("extraOf 只接受对象，其余一律空对象", () => {
    expect(extraOf(null)).toEqual({});
    expect(extraOf({ extra: "x" })).toEqual({});
    expect(extraOf({ extra: { count: 3 } })).toEqual({ count: 3 });
  });

  test("kindOfRow 区分分卷系列与视频/图片/混合目录", () => {
    expect(kindOfRow({ kind: "group" })).toEqual({ kind: "group", ext: "group" });
    expect(kindOfRow({ kind: "pack", mediaType: "video" })).toEqual({ kind: "video-folder", ext: "video" });
    expect(kindOfRow({ kind: "pack", mediaType: "image" })).toEqual({ kind: "image-folder", ext: "image" });
    expect(kindOfRow({ kind: "pack" })).toEqual({ kind: "media-folder", ext: "media" });
  });

  test("nodeShape 统一卡片字段，单文件计数固定为 1", () => {
    const video = nodeShape({ name: "ep.mkv", pathKey: "p\\ep.mkv", parentPath: "p", matchedTags: ["x"] }, "Fav", "video", "video");
    expect(video.key).toBe("p\\ep.mkv");
    expect(video.dir).toBe("p");
    expect(video.folder).toBe("Fav");
    expect(video.videoCount).toBe(1);
    expect(video.tags).toEqual(["x"]);

    const pack = nodeShape({ name: "series", pathKey: "p\\series", extra: { count: 4, videoCount: 4 } }, "Fav", "pack", "video");
    expect(pack.count).toBe(4);
    expect(pack.videoCount).toBe(4);
    expect(pack.imageCount).toBe(0);
    expect(pack.dir).toBe("p\\series");
    expect(pack.children).toEqual([]);
  });
});
