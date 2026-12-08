import { test, expect } from "./fixtures.js";
import { boot, visit } from "./app.js";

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

  // 有第一条评分前不出现评分筛选触发器
  await expect(page.locator(".home-page .score-trigger")).toHaveCount(0);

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

  // 封面角标即时出现；评分筛选触发器随第一条评分出现在 hero 元信息行
  const firstCell = page.locator(".home-page .book-cell").first();
  await expect(firstCell.locator(".cover-score")).toBeVisible();
  await expect(firstCell.locator(".cover-score")).toHaveAttribute("aria-label", "评分 3 星");
  await expect(page.locator(".home-page .score-trigger")).toBeVisible();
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

test("评分筛选：触发器打开面板选档，即时过滤且计数正确", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  const cells = page.locator(".home-page .book-cell");
  await expect(cells.first()).toBeVisible();
  const total = await cells.count();
  expect(total).toBeGreaterThanOrEqual(3);
  await expect(page.locator(".home-page .score-trigger")).toHaveCount(0);

  // 前两本分别打 5 星与 3 星，其余不评
  await openRating(page, 0);
  await clickStar(page, 5);
  await closeMenu(page);
  await openRating(page, 1);
  await clickStar(page, 3);
  await closeMenu(page);

  const trigger = page.locator(".home-page .score-trigger");
  const panel = page.locator(".score-panel");
  const count = page.locator(".score-count");
  await expect(trigger).toBeVisible();

  // 触发器在 hero 元信息行内；hero 与网格之间不再有任何元素，间距就是 hero 的 margin-bottom
  expect(await trigger.evaluate((el) => !!el.closest(".shelf-hero"))).toBe(true);
  const layout = await page.evaluate(() => {
    const hero = document.querySelector(".home-page .shelf-hero");
    const grid = document.querySelector(".home-page .book-grid");
    const between = [];
    for (let el = hero.nextElementSibling; el && el !== grid; el = el.nextElementSibling) {
      between.push(el.className);
    }
    return {
      between,
      gap: Math.round(grid.getBoundingClientRect().top - hero.getBoundingClientRect().bottom),
      margin: Math.round(parseFloat(getComputedStyle(hero).marginBottom)),
    };
  });
  expect(layout.between).toEqual([]);
  expect(layout.gap).toBe(layout.margin);

  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".score-option")).toHaveCount(6);

  // 默认向上展开：面板完整在视口内，且不遮首行封面
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const panelBox = await panel.boundingBox();
  expect(panelBox.x).toBeGreaterThanOrEqual(0);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(1280 + 1);
  expect(panelBox.y).toBeGreaterThanOrEqual(0);
  const gridTop = await page
    .locator(".home-page .book-grid")
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(gridTop + 1);

  await page.locator('.score-option[aria-label="4 星及以上"]').click();
  await expect(cells).toHaveCount(1);
  await expect(count).toHaveText(`显示 1 / ${total}`);
  await expect(page.locator('.score-option[aria-label="4 星及以上"]')).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await expect(trigger).toHaveAttribute("aria-label", "按评分筛选，当前 4 星及以上");
  await expect(trigger).toContainText("≥4");
  // 选档不自动关面板，便于连续调档看计数
  await expect(panel).toBeVisible();

  await page.locator('.score-option[aria-label="3 星及以上"]').click();
  await expect(cells).toHaveCount(2);
  await expect(count).toHaveText(`显示 2 / ${total}`);
  await expect(trigger).toContainText("≥3");
  await expect(panel).toBeVisible();

  // 「全部」恢复；再点当前档位不会取消，取消只走显式「全部」
  await page.locator('.score-option[aria-label="全部"]').click();
  await expect(cells).toHaveCount(total);
  await expect(trigger).toHaveAttribute("aria-label", "按评分筛选，当前显示全部");
  await expect(page.locator('.score-option[aria-label="全部"]')).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await expect(panel).toBeVisible();
});

test("评分筛选：筛空时给出清筛选出口", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

  await openRating(page, 0);
  await clickStar(page, 3);
  await closeMenu(page);

  const trigger = page.locator(".home-page .score-trigger");
  await trigger.click();
  await page.locator('.score-option[aria-label="5 星及以上"]').click();
  await expect(page.locator(".score-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".score-panel")).toHaveCount(0);

  await expect(page.locator(".home-page .empty-title")).toContainText("没有 ≥ 5 星的条目");
  await expect(page.locator(".home-page .empty-sub")).toContainText("右键或长按任意条目可打分");
  await page.locator(".home-page .empty-cta").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-label", "按评分筛选，当前显示全部");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("评分筛选：键盘可打开—选档—关闭并归还焦点", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  const cells = page.locator(".home-page .book-cell");
  await expect(cells.first()).toBeVisible();
  const total = await cells.count();

  // 第一本 3 星，其余不评，作为「全部」与筛后的对比
  await openRating(page, 0);
  await clickStar(page, 3);
  await closeMenu(page);

  const trigger = page.locator(".home-page .score-trigger");
  const panel = page.locator(".score-panel");
  await expect(trigger).toBeVisible();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await expect(cells).toHaveCount(total);
  // 打开后焦点落在当前选中项（默认「全部」）
  await expect(page.locator('.score-option[aria-label="全部"]')).toBeFocused();

  // 方向键移动即选中；列表与 aria-checked 同步变化
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('.score-option[aria-label="1 星及以上"]')).toHaveAttribute(
    "aria-checked",
    "true"
  );
  await expect(page.locator('.score-option[aria-label="1 星及以上"]')).toBeFocused();
  await expect(cells).toHaveCount(1);

  // Esc 关闭并把焦点归还触发器
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test.describe("评分筛选：手机", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("评分筛选：390×844 为底部弹层且触控目标 ≥44px", async ({ page }) => {
    // 窄屏没有侧栏（.nav-list），用底部 Tab 栏判断外壳就绪
    await page.goto("/ui-test.html");
    await page.waitForFunction(() => window.__UI_MOCK__?.ready === true);
    await expect(page.locator(".mobile-tabbar")).toBeVisible();
    await page.locator(".hub-card--comic").click();
    await expect(page.locator(".home-page .book-cell").first()).toBeVisible();

    await openRating(page, 0);
    await clickStar(page, 3);
    await closeMenu(page);

    const trigger = page.locator(".home-page .score-trigger");
    await expect(trigger).toBeVisible();
    // 触发器与统计文案单行、不出屏、触控高度 44px
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox.height).toBeGreaterThanOrEqual(44);
    expect(triggerBox.x).toBeGreaterThanOrEqual(0);
    expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(390 + 1);

    await trigger.click();
    const panel = page.locator('.score-panel[data-variant="sheet"]');
    await expect(panel).toBeVisible();
    await expect(page.locator(".score-scrim")).toBeVisible();
    // 等上滑动画结束再测位置（动画期间面板还在视口下方）
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

    // 面板完整在视口内，chip 触控目标 ≥44px
    const panelBox = await panel.boundingBox();
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(390 + 1);
    expect(panelBox.y).toBeGreaterThanOrEqual(0);
    expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(844 + 1);
    const optionBox = await page.locator('.score-option[aria-label="全部"]').boundingBox();
    expect(optionBox.height).toBeGreaterThanOrEqual(44);

    // 关闭按钮可用，关闭后焦点回触发器
    await page.locator(".score-close").click();
    await expect(panel).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test("评分筛选：文件夹书架也把触发器挂在 hero 元信息行", async ({ page }) => {
  await visit(page, "#/shelf");
  await page.locator(".fav-page .plate").first().click();
  await expect(page.locator(".fav-page .book-grid")).toBeVisible();
  const cells = page.locator(".fav-page .book-cell");
  await expect(cells.first()).toBeVisible();
  const total = await cells.count();
  await expect(page.locator(".fav-page .score-trigger")).toHaveCount(0);

  await cells.first().click({ button: "right" });
  await page.locator(".ctx-item").filter({ hasText: "评分" }).click();
  await expect(page.locator(".ctx-rating")).toBeVisible();
  await clickStar(page, 3);
  await closeMenu(page);

  const trigger = page.locator(".fav-page .score-trigger");
  await expect(trigger).toBeVisible();
  expect(await trigger.evaluate((el) => !!el.closest(".shelf-hero"))).toBe(true);

  // 书架页的下限作用域是当前文件夹，选 ≥4 后筛空，面板计数同步
  await trigger.click();
  await page.locator('.score-option[aria-label="4 星及以上"]').click();
  await expect(page.locator(".fav-page .empty-title")).toContainText("没有 ≥ 4 星的条目");
  await expect(page.locator(".score-count")).toHaveText(`显示 0 / ${total}`);
  await page.locator('.score-option[aria-label="全部"]').click();
  await expect(cells).toHaveCount(total);
});
