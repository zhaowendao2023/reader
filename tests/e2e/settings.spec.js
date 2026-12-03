import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

test("设置：分组与关键项", async ({ page }) => {
  await visit(page, "#/settings");
  await expect(page.locator(".settings-page")).toBeVisible();
  await expect(page.locator(".nav-item.active .nav-label")).toHaveText("设置");
  expect(await page.locator(".settings-page .group-head").count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator(".settings-page .set-name").filter({ hasText: "深色主题" })).toHaveCount(1);
});
