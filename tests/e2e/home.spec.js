import { test, expect } from "./fixtures.js";
import { boot } from "./app.js";

test("主界面：双卡片与侧栏入口", async ({ page }) => {
  await boot(page);
  await expect(page.locator(".home-page .hero-title")).toHaveText("主界面");
  await expect(page.locator(".hub-card")).toHaveCount(2);
  await expect(page.locator(".nav-item.active .nav-label")).toHaveText("主界面");
  await expect(page.locator(".nav-list .nav-label").filter({ hasText: "收藏" })).toHaveCount(1);
});

test("主界面：进漫画聚合，再走侧栏回来", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .hero-title")).toHaveText("漫画");
  expect(await page.locator(".home-page .book-cell").count()).toBeGreaterThanOrEqual(3);

  await page.locator(".nav-item").filter({ hasText: "主界面" }).first().click();
  await expect(page.locator(".home-page .hero-title")).toHaveText("主界面");
  await expect(page.locator(".hub-card")).toHaveCount(2);
});
