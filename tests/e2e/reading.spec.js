import { test, expect } from "./fixtures.js";
import { boot } from "./app.js";

test("漫画阅读：聚合 → 点条目 → Reader 解出首屏", async ({ page }) => {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-grid")).toBeVisible();

  await page.locator(".home-page .book-cell").filter({ hasText: "Vol 01" }).first().click();
  await expect(page.locator(".reader-root")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".reader-root .img-list")).toBeVisible();
  await expect(page.locator(".reader-root .img-list img").first()).toHaveAttribute("src", /^blob:/);
  expect(await page.locator(".img-list .page-slot--loaded").count()).toBeGreaterThan(0);
});
