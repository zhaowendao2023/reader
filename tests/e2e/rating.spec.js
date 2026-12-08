import { test, expect } from "./fixtures.js";
import { boot } from "./app.js";

// 评分走右键菜单的第三态：列表 → 星级面板。这里用真实鼠标事件走一遍，
// 因为「面板换态时指针是否被当成输入」只有真实坐标才能复现。
const openRating = async (page, cellIndex = 0) => {
  const cell = page.locator(".home-page .book-cell").nth(cellIndex);
  await cell.click({ button: "right" });
  await expect(page.locator(".ctx-menu")).toBeVisible();
  await page.locator(".ctx-item").filter({ hasText: "评分" }).click();
  await expect(page.locator(".ctx-rating")).toBeVisible();
};

const invokeRatings = (page) =>
  page.evaluate(() => window.__TAURI_INTERNALS__.invoke("list_ratings", {}));

// 点第 stars 颗星。面板刚换出来时命中区是禁用的（pointer-events:none），
// 必须先真实移动指针把输入「激活」；这里用坐标移动而不是 locator.click，
// 顺带验证了「不移动指针就不能写入」。
const clickStar = async (page, stars) => {
  const box = await page.locator(".ctx-rating .ctx-star").nth(stars - 1).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
  await page.waitForFunction(() =>
    document.querySelector(".ctx-rating .ctx-stars")?.classList.contains("is-armed")
  );
  await page.mouse.down();
  await page.mouse.up();
};

const closeMenu = async (page) => {
  await page.keyboard.press("Escape");
  await expect(page.locator(".ctx-menu")).toHaveCount(0);
};

test("评分：打开面板不动指针不预览，点星写入后面板保持", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  // 有第一条评分前不出现过滤条
  await expect(page.locator(".home-page .score-filter")).toHaveCount(0);

  await openRating(page);
  await expect(page.locator(".ctx-rating-value")).toHaveText("未评分");
  await expect(page.locator(".ctx-star-glyph--on")).toHaveCount(0);
  await expect(page.locator(".ctx-rating-clear")).toHaveCount(0);

  // 第 3 颗 = 3 星 = 档位 6
  await clickStar(page, 3);
  await expect(page.locator(".ctx-rating")).toBeVisible();
  await expect(page.locator(".ctx-rating-value")).toHaveText("3 星");
  await expect(page.locator(".ctx-star-glyph--on")).toHaveCount(3);
  await expect(page.locator(".ctx-rating-clear")).toBeVisible();

  const rating = await invokeRatings(page);
  expect(rating).toHaveLength(1);
  expect(rating[0].score).toBe(6);

  // 封面角标即时出现；过滤条随第一条评分出现
  const firstCell = page.locator(".home-page .book-cell").first();
  await expect(firstCell.locator(".cover-score")).toBeVisible();
  await expect(firstCell.locator(".cover-score")).toHaveAttribute("aria-label", "评分 3 星");
  await expect(page.locator(".home-page .score-filter")).toBeVisible();
});

test("评分：一次打开内设 3 → 改 4 → 清除", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  await openRating(page);

  await clickStar(page, 3);
  await expect(page.locator(".ctx-rating-value")).toHaveText("3 星");
  await expect((await invokeRatings(page))[0].score).toBe(6);

  await clickStar(page, 4);
  await expect(page.locator(".ctx-rating-value")).toHaveText("4 星");
  await expect((await invokeRatings(page))[0].score).toBe(8);

  // 清除是显式按钮：同一次打开内可达，不靠「重开菜单再点同一档」
  await page.locator(".ctx-rating-clear").click();
  await expect(page.locator(".ctx-rating")).toBeVisible();
  await expect(page.locator(".ctx-rating-value")).toHaveText("未评分");
  await expect(page.locator(".ctx-star-glyph--on")).toHaveCount(0);
  await expect(page.locator(".ctx-rating-clear")).toHaveCount(0);
  expect(await invokeRatings(page)).toHaveLength(0);
});

test("评分：双击「评分」入口不写库", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  const cell = page.locator(".home-page .book-cell").first();
  await cell.click({ button: "right" });
  const item = page.locator(".ctx-item").filter({ hasText: "评分" });
  await expect(item).toBeVisible();
  const box = await item.boundingBox();
  // 第二次 click 会落在原位换出的星格上；detail > 1 必须被忽略
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);

  await expect(page.locator(".ctx-rating")).toBeVisible();
  await expect(page.locator(".ctx-rating-value")).toHaveText("未评分");
  expect(await invokeRatings(page)).toHaveLength(0);
});

test("评分：保存失败时面板可见错误并回滚到旧值", async ({ page }) => {
  test.info().annotations.push({ type: "allow-console-error", description: "RATING" });

  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  // 先存一个 3 星，作为失败时回滚的旧值
  await openRating(page);
  await clickStar(page, 3);
  await expect(page.locator(".ctx-rating-value")).toHaveText("3 星");
  await closeMenu(page);

  // 注入 set_rating 失败
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__ORIGINAL_INVOKE__ = original;
    window.__TAURI_INTERNALS__.invoke = (cmd, args, options) =>
      cmd === "set_rating"
        ? Promise.reject(new Error("mock: injected set_rating failure"))
        : original(cmd, args, options);
  });

  await openRating(page);
  await expect(page.locator(".ctx-rating-value")).toHaveText("3 星");
  await clickStar(page, 4);

  await expect(page.locator(".ctx-rating .ctx-error")).toBeVisible();
  await expect(page.locator(".ctx-rating .ctx-error")).toContainText("评分保存失败");
  await expect(page.locator(".ctx-rating-value")).toHaveText("3 星");
  expect((await invokeRatings(page))[0].score).toBe(6);

  // 恢复后控件仍可点：重试成功，错误消失
  await page.evaluate(() => {
    window.__TAURI_INTERNALS__.invoke = window.__ORIGINAL_INVOKE__;
  });
  await clickStar(page, 2);
  await expect(page.locator(".ctx-rating-value")).toHaveText("2 星");
  await expect(page.locator(".ctx-rating .ctx-error")).toHaveCount(0);
  expect((await invokeRatings(page))[0].score).toBe(4);
});

test("过滤：有评分才出现，点几颗就只留 ≥ 该分数的条目", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  const cells = page.locator(".home-page .book-cell");
  await expect(cells.first()).toBeVisible();
  const total = await cells.count();
  expect(total).toBeGreaterThanOrEqual(3);
  await expect(page.locator(".home-page .score-filter")).toHaveCount(0);

  // 前两本分别打 5 星与 3 星，其余不评
  await openRating(page, 0);
  await clickStar(page, 5);
  await closeMenu(page);
  await openRating(page, 1);
  await clickStar(page, 3);
  await closeMenu(page);

  const filter = page.locator(".home-page .score-filter");
  await expect(filter).toBeVisible();
  await filter.locator('.sf-chip[aria-label="4 星及以上"]').click();
  await expect(cells).toHaveCount(1);
  await expect(filter.locator(".sf-count")).toHaveText(`显示 1 / ${total}`);

  // ≥ 3 星 → 两本都在（等号包含在内）
  await filter.locator('.sf-chip[aria-label="3 星及以上"]').click();
  await expect(cells).toHaveCount(2);

  // 「全部」恢复
  await filter.locator(".sf-chip--all").click();
  await expect(cells).toHaveCount(total);
});

test("过滤：筛空时给出清筛选的出口", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  await openRating(page, 0);
  await clickStar(page, 3);
  await closeMenu(page);

  await page
    .locator(".home-page .score-filter")
    .locator('.sf-chip[aria-label="5 星及以上"]')
    .click();
  await expect(page.locator(".home-page .empty-title")).toContainText("没有 ≥ 5 星的条目");
  await expect(page.locator(".home-page .empty-sub")).toContainText("右键或长按任意条目可打分");
  await page.locator(".home-page .empty-cta").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();
});
