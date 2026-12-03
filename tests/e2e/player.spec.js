import { test, expect } from "./fixtures.js";
import { visit } from "./app.js";

test("播放器：点开视频后进度条、时间与同目录播放列表都在", async ({ page }) => {
  await visit(page, "#/shelf");
  await page.locator(".fav-page .plate").first().click();
  await page.locator(".fav-page .book-cell").filter({ hasText: "Making Of.mp4" }).first().click();

  await expect(page.locator(".video-page .bar-progress .seek")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".video-page .seek-time").first()).toContainText(/\d+:\d+/);
  await expect(page.locator(".video-page .head-title")).toContainText("Making Of");
  expect(await page.locator(".video-page .pl-item").count()).toBeGreaterThanOrEqual(2);
});
