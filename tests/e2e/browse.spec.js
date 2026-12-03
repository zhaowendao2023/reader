import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

const ENTRY = ".browser .entry, .browser .grid-card";

test("文件夹预览：根目录 → F:\\ → Comics → 侧栏回根", async ({ page }) => {
  await visit(page, "#/browse");
  await expect(page.locator(".browser .browser-list, .browser .browser-grid").first()).toBeVisible();
  await expect(page.locator(".browser .crumb.active")).toHaveText("根目录");
  expect(await page.locator(".browser .entry-name, .browser .grid-name").count()).toBeGreaterThanOrEqual(1);

  await page.locator(ENTRY).filter({ hasText: "F:\\" }).first().click();
  await expect(page.locator(".browser .crumb.active")).toHaveText("F:\\");

  await page.locator(ENTRY).filter({ hasText: "Comics" }).first().click();
  await expect(page.locator(".browser .crumb.active")).toHaveText("Comics");

  await page.locator(".nav-item").filter({ hasText: "文件夹预览" }).first().click();
  await expect(page.locator(".browser .crumb.active")).toHaveText("根目录");
});
