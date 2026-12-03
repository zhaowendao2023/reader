import { describe, expect, test } from "vitest";
import { TAG_KINDS, inferTagKind, inferTagKindFromTitle, kindLabel } from "../../src/utils/tagKind.js";

const SIX_TITLES = ["a.cbz", "b.cbz", "c.cbz", "d.cbz", "e.cbz", "f.cbz"];

describe("标签类型推断", () => {
  test("kindLabel 覆盖四种类型与兜底", () => {
    expect(kindLabel("author")).toBe("作者");
    expect(kindLabel("series")).toBe("系列");
    expect(kindLabel("character")).toBe("角色");
    expect(kindLabel("genre")).toBe("题材");
    expect(kindLabel("")).toBe("其它");
    expect(kindLabel("unknown")).toBe("其它");
    expect(TAG_KINDS.map((k) => k.value)).toEqual(["author", "series", "character", "genre", ""]);
  });

  test("题材词库直接命中", () => {
    expect(inferTagKind("全彩", [])).toBe("genre");
    expect(inferTagKind("日漫", [])).toBe("genre");
  });

  test("系列词典直接命中", () => {
    expect(inferTagKind("原神", [])).toBe("series");
    expect(inferTagKind("进击的巨人", [])).toBe("series");
  });

  test("标题数达到 6 条时回落为系列", () => {
    expect(inferTagKind("某个没人认识的名字", SIX_TITLES)).toBe("series");
    expect(inferTagKind("某个没人认识的名字", ["a.cbz"])).toBe("");
  });

  test("括号标注命中作者，正文命中角色", () => {
    expect(inferTagKindFromTitle("banssee", "【banssee】女仆忤逆小队.cbz")).toBe("author");
    expect(inferTagKindFromTitle("忤逆小队", "【banssee】女仆忤逆小队.cbz")).toBe("character");
    expect(inferTagKindFromTitle("忤逆小队", "无关系标题.cbz")).toBe("");
    expect(inferTagKindFromTitle("", "任意.cbz")).toBe("");
  });

  test("批量推断按半数标题命中判定", () => {
    expect(inferTagKind("banssee", ["【banssee】一.cbz", "【banssee】二.cbz", "别的.cbz"])).toBe("author");
    expect(inferTagKind("banssee", ["【banssee】一.cbz", "别的.cbz", "又别的.cbz"])).toBe("");
  });
});
