import { describe, expect, test } from "vitest";
import {
  COMIC_EXTS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  extOf,
  imageDims,
  isComicFile,
  isImage,
  isVideo,
  joinPath,
  mimeForImage,
  packKindFor,
} from "../../src/utils/media.js";

describe("扩展名判定", () => {
  test("extOf 取最后一个点后的后缀并小写", () => {
    expect(extOf("A.B.Cbz")).toBe("cbz");
    expect(extOf("noext")).toBe("");
    expect(extOf(".hidden")).toBe("");
  });

  test("isVideo / isImage / isComicFile 按扩展名分类", () => {
    expect(isVideo("ep 01.MKV")).toBe(true);
    expect(isVideo("ep 01.jpg")).toBe(false);
    expect(isImage("Cover.PNG")).toBe(true);
    expect(isImage("clip.mp4")).toBe(false);
    expect(isComicFile("book.epub")).toBe(true);
    expect(isComicFile("book.rar")).toBe(false);
    expect(VIDEO_EXTS).toContain("m2ts");
    expect(IMAGE_EXTS).toContain("webp");
    expect(COMIC_EXTS).toContain("mobi");
  });

  test("packKindFor 按有无视频/图片给出目录类型", () => {
    expect(packKindFor(2, 3)).toBe("media-folder");
    expect(packKindFor(2, 0)).toBe("video-folder");
    expect(packKindFor(0, 3)).toBe("image-folder");
    expect(packKindFor(0, 0)).toBe("");
  });

  test("joinPath 跟随基准路径的分隔符", () => {
    expect(joinPath("F:\\Comics", "a.cbz")).toBe("F:\\Comics\\a.cbz");
    expect(joinPath("F:\\Comics\\", "a.cbz")).toBe("F:\\Comics\\a.cbz");
    expect(joinPath("/home/x", "a.cbz")).toBe("/home/x/a.cbz");
  });

  test("mimeForImage 覆盖看图用到的常见格式", () => {
    expect(mimeForImage("A.JPG")).toBe("image/jpeg");
    expect(mimeForImage("a.webp")).toBe("image/webp");
    expect(mimeForImage("a.avif")).toBe("image/avif");
    expect(mimeForImage("a.xyz")).toBe("");
  });
});

describe("imageDims 读文件头取尺寸", () => {
  test("PNG：IHDR 的宽高", () => {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
    bytes.set([0, 0, 3, 0x20], 16); // 800
    bytes.set([0, 0, 2, 0x58], 20); // 600
    expect(imageDims(bytes)).toEqual({ w: 800, h: 600 });
  });

  test("GIF：小端宽高", () => {
    const bytes = new Uint8Array(24);
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x03, 0x58, 0x02], 0);
    expect(imageDims(bytes)).toEqual({ w: 0x0320, h: 0x0258 });
  });

  test("BMP：自顶向下负高度取绝对值", () => {
    const bytes = new Uint8Array(30);
    bytes[0] = 0x42;
    bytes[1] = 0x4d;
    bytes.set([0, 0, 3, 0x20], 18);
    bytes.set([255, 255, 253, 0xa8], 22); // -600
    expect(imageDims(bytes)).toEqual({ w: 800, h: 600 });
  });

  test("JPEG：扫描到 SOF 段", () => {
    const bytes = new Uint8Array(30);
    bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20], 0);
    expect(imageDims(bytes)).toEqual({ h: 600, w: 800 });
  });

  test("WebP VP8X：24 位宽高 +1", () => {
    const bytes = new Uint8Array(30);
    bytes.set([0x52, 0x49, 0x46, 0x46], 0);
    bytes.set([0x56, 0x50, 0x38, 0x58], 12);
    bytes.set([0x1f, 0, 0], 24); // w-1 = 31
    bytes.set([0x2f, 0, 0], 27); // h-1 = 47
    expect(imageDims(bytes)).toEqual({ w: 32, h: 48 });
  });

  test("无法识别的头与短缓冲返回 null", () => {
    expect(imageDims(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(imageDims(new Uint8Array(30))).toBeNull();
  });
});
