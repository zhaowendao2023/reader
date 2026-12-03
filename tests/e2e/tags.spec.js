import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

test("标签：分区、精选与点选交集", async ({ page }) => {
  await visit(page, "#/tags");
  await expect(page.locator(".cloud-grid")).toBeVisible();
  await expect(page.locator(".nav-item.active .nav-label")).toHaveText("标签");
  expect(await page.locator(".tag-chip").count()).toBeGreaterThanOrEqual(6);
  expect(await page.locator(".kind-label").count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator(".book-cell").first()).toBeVisible();

  // 分组标题吸顶会盖住标签，直接派发联动事件比点坐标稳
  await page
    .locator(".tag-chip")
    .filter({ hasText: "测试作者" })
    .first()
    .evaluate((el) => el.click());
  await expect(page.locator(".tag-chip.selected")).toHaveCount(1);
  await expect(page.locator(".sel-hit")).toContainText(/命中 \d+ 条/);
  expect(await page.locator(".book-cell, .file-hit").count()).toBeGreaterThan(0);
});
