import { describe, expect, test } from "vitest";
import { hexToRgba, tagColor } from "../../src/utils/tagColor.js";

const PALETTE = ["#e5484d", "#f76b15", "#eab308", "#46a758", "#12a594", "#0090ff", "#6e56cf", "#d6409f", "#0ea5e9", "#e93d82", "#ca8a04", "#8b5cf6"];

describe("标签配色", () => {
  test("同名恒同色，且落在调色板内", () => {
    expect(tagColor("日漫")).toBe(tagColor("日漫"));
    expect(PALETTE).toContain(tagColor("日漫"));
    expect(PALETTE).toContain(tagColor("全彩"));
  });

  test("不同名字分散到不同颜色", () => {
    const picks = new Set(["日漫", "全彩", "单行本", "日常", "悬疑", "短篇"].map((n) => tagColor(n)));
    expect(picks.size).toBeGreaterThan(1);
  });

  test("空名回落到调色板首色", () => {
    expect(tagColor()).toBe(PALETTE[0]);
    expect(tagColor("")).toBe(PALETTE[0]);
  });

  test("hexToRgba 支持 6 位 hex，非法值原样返回", () => {
    expect(hexToRgba("#e5484d", 0.12)).toBe("rgba(229, 72, 77, 0.12)");
    expect(hexToRgba("e5484d", 1)).toBe("rgba(229, 72, 77, 1)");
    expect(hexToRgba("red", 0.5)).toBe("red");
    expect(hexToRgba("#fff", 0.5)).toBe("#fff");
  });
});
