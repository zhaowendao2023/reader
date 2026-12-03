import { afterEach, vi } from "vitest";
import { describe, expect, test } from "vitest";

// itemKey 在模块顶层读 navigator.userAgent 决定是否走 Windows 归一化，
// 所以先用 stubGlobal 固定平台，再动态导入。
const loadWindows = async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
  return import("../../src/utils/itemKey.js");
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("条目路径 key", () => {
  test("Windows 下统一小写并转反斜杠", async () => {
    const { canonKey } = await loadWindows();
    expect(canonKey("F:/Comics/A.CBZ")).toBe("f:\\comics\\a.cbz");
    expect(canonKey("d:\\x\\Y.mkv")).toBe("d:\\x\\y.mkv");
    expect(canonKey(null)).toBe("");
    expect(canonKey(undefined)).toBe("");
  });

  test("非 Windows 平台保持原样", async () => {
    vi.resetModules();
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux)" });
    const { canonKey } = await import("../../src/utils/itemKey.js");
    expect(canonKey("/home/A.cbz")).toBe("/home/A.cbz");
  });

  test("itemId 是同一路径的稳定 sha256（64 位十六进制）", async () => {
    const { itemId } = await loadWindows();
    const a = await itemId("F:/Comics/A.CBZ");
    const b = await itemId("f:\\comics\\a.cbz");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    const other = await itemId("F:/Comics/B.CBZ");
    expect(other).not.toBe(a);
  });
});
