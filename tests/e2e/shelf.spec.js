import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

test("收藏：总览两张分组卡片", async ({ page }) => {
  await visit(page, "#/shelf");
  await expect(page.locator(".fav-page .plate-grid")).toBeVisible();
  await expect(page.locator(".fav-page .plate")).toHaveCount(2);
  await expect(page.locator(".fav-page .hero-title")).toHaveText("收藏");
  await expect(page.locator(".nav-item.active .nav-label")).toHaveText("收藏");
});

test("收藏：点开收藏夹看到漫画与图包", async ({ page }) => {
  await visit(page, "#/shelf");
  await page.locator(".fav-page .plate").first().click();
  await expect(page.locator(".fav-page .book-grid")).toBeVisible();
  await expect(page.locator(".fav-page .book-name").filter({ hasText: "Vol 01" })).toHaveCount(1);
  await expect(page.locator(".fav-page .book-name").filter({ hasText: "Art Pack" })).toHaveCount(1);
});
