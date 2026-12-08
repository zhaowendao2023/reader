import { describe, expect, test } from "vitest";
import {
  MAX_SCORE,
  filterLabel,
  formatStars,
  matchesMin,
  scoreToStars,
  starsToScore,
} from "../../src/utils/rating.js";

describe("评分刻度换算", () => {
  test("整颗与半颗都落在 1..10 的整数档位上", () => {
    expect(starsToScore(0.5)).toBe(1);
    expect(starsToScore(1)).toBe(2);
    expect(starsToScore(1.5)).toBe(3);
    expect(starsToScore(3.5)).toBe(7);
    expect(starsToScore(5)).toBe(MAX_SCORE);
  });

  test("非半颗输入吸附到最近的半颗", () => {
    expect(starsToScore(1.3)).toBe(3); // → 1.5
    expect(starsToScore(1.2)).toBe(2); // → 1
    expect(starsToScore(2.26)).toBe(5); // → 2.5
  });

  test("越界与非法输入一律视为未评分", () => {
    expect(starsToScore(0)).toBe(0);
    expect(starsToScore(-1)).toBe(0);
    expect(starsToScore(null)).toBe(0);
    expect(starsToScore(undefined)).toBe(0);
    expect(starsToScore("abc")).toBe(0);
    expect(starsToScore(99)).toBe(MAX_SCORE, "超过五颗按满分封顶");
  });

  test("档位回算星值", () => {
    expect(scoreToStars(0)).toBe(0);
    expect(scoreToStars(1)).toBe(0.5);
    expect(scoreToStars(7)).toBe(3.5);
    expect(scoreToStars(10)).toBe(5);
    expect(starsToScore(scoreToStars(7))).toBe(7, "换算往返稳定");
  });

  test("文案：带半颗、满分、未评分", () => {
    expect(formatStars(7)).toBe("3.5 星");
    expect(formatStars(10)).toBe("5 星");
    expect(formatStars(0)).toBe("未评分");
  });

  test("过滤是下限语义：等于下限也算命中", () => {
    expect(matchesMin(7, 7)).toBe(true, "3.5 >= 3.5");
    expect(matchesMin(8, 7)).toBe(true);
    expect(matchesMin(6, 7)).toBe(false, "3 < 3.5");
    expect(matchesMin(0, 7)).toBe(false, "未评分不满足任何下限");
  });

  test("下限为 0 表示不过滤，未评分条目也留下", () => {
    expect(matchesMin(0, 0)).toBe(true);
    expect(matchesMin(7, 0)).toBe(true);
    expect(matchesMin(0, null)).toBe(true);
    expect(matchesMin(0, undefined)).toBe(true);
  });

  test("过滤条档位文案", () => {
    expect(filterLabel(1)).toBe("★");
    expect(filterLabel(3)).toBe("★★★");
    expect(filterLabel(0)).toBe("");
  });
});
