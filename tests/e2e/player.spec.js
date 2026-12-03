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

test("播放器：暂停后控制栏保持可见，音量浮层带静音入口", async ({ page }) => {
  await visit(page, "#/shelf");
  await page.locator(".fav-page .plate").first().click();
  await page.locator(".fav-page .book-cell").filter({ hasText: "Making Of.mp4" }).first().click();
  await expect(page.locator(".video-page .seek")).toBeVisible({ timeout: 15_000 });

  // 暂停后不再套用播放中的 3 秒 idle 规则
  await page.locator(".video-page .bar-transport .bar-btn.play").click();
  await page.waitForTimeout(3600);
  await expect(page.locator(".video-page .top-chrome")).not.toHaveClass(/chrome-hidden/);
  await expect(page.locator(".video-page .bottom-chrome")).not.toHaveClass(/chrome-hidden/);

  // 移动端唯一的静音入口在音量浮层里
  await page.locator(".video-page .volume-wrap .bar-btn").click();
  await expect(page.locator(".video-page .volume-mute")).toBeVisible();
});
