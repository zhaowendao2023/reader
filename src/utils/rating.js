// 评分刻度的唯一换算入口：库里存 1..10 的半星整数，界面上说「几颗星」。
//
// 为什么不用浮点：过滤要按「≥ N 星」做等值边界的比较，3.5 星写成 3.5 再乘 2 会
// 在 7.000000001 这种地方漏掉一条；整数档位让 >= 变成整数比较，边界不会抖。
// 所有「星 ↔ 档位」的换算都必须走这里，不要在各页面各写一遍 /2。

export const MAX_SCORE = 10;
export const MAX_STARS = 5;

/** 点击用的星值（含 .5）→ 库里的档位整数；越界与非法值一律视为未评分（0）。 */
export const starsToScore = (stars) => {
  const n = Number(stars);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // 先吸附到最近的半颗，再取整到档位：1.3 星不是合法输入，吸到 1.5。
  const snapped = Math.round(n * 2) / 2;
  const score = Math.round(snapped * 2);
  if (score < 1) return 0;
  return Math.min(score, MAX_SCORE);
};

/** 库里的档位整数 → 星值（可能是 x.5）。未评分返回 0。 */
export const scoreToStars = (score) => {
  const n = Number(score);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), MAX_SCORE) / 2;
};

/**
 * 第 i 颗星（1..5）的填充比例：0 / 0.5 / 1。
 *
 * 两处面板用同一公式，避免把「半颗怎么算」各写一遍；返回值直接喂给
 * `.ctx-star[data-fill]` 与两层图标的裁剪，不做四舍五入。
 */
export const starFill = (score, starIndex) => {
  const v = scoreToStars(score);
  return Math.max(0, Math.min(1, v - (starIndex - 1)));
};

/** 菜单/角标上的文案：「3.5 星」「5 星」「未评分」。 */
export const formatStars = (score) => {
  const stars = scoreToStars(score);
  return stars > 0 ? `${stars} 星` : "未评分";
};

/**
 * 过滤谓词：条目分数是否达到下限。
 *
 * `minScore <= 0` 表示「全部」，任何条目都命中（包括未评分的 0 分）。
 * 这条分支必须显式写出：否则 0 >= 0 虽然也真，但语义上是「不过滤」，
 * 后续若有人把未评分当成 -1，行为会悄悄变掉。
 */
export const matchesMin = (score, minScore) => {
  if (!minScore || minScore <= 0) return true;
  return Number(score) >= Number(minScore);
};

/** 过滤条上显示的档位文案：1 → 「★」、3 → 「★★★」。 */
export const filterLabel = (stars) => "★".repeat(Math.max(0, Math.floor(stars)));
