import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

test("搜索：关键词命中并分组", async ({ page }) => {
  await visit(page, "#/search?q=Test");
  await expect(page.locator(".search-page .hero-title")).toContainText("Test");
  await expect(page.locator(".search-page .hero-sub")).toContainText(/共 [1-9]\d* 条匹配/);

  const results =
    (await page.locator(".search-page .book-cell").count()) +
    (await page.locator(".search-page .file-hit").count());
  expect(results).toBeGreaterThan(0);
});
