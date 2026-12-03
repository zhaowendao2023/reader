import { test, expect } from "./fixtures.js";
import { boot } from "./app.js";

const DIR = "f:\\comics\\art pack";
const FIRST = "01 Art Pack.png";

// 媒体路由用文件路径的 SHA-256 作 id，与 src 侧算法一致
async function mediaId(page, key) {
  return page.evaluate(async (text) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }, key);
}

test("图包查看器：枚举同目录三张图并显示 01 / 03", async ({ page }) => {
  await boot(page);
  const id = await mediaId(page, `${DIR}\\${FIRST.toLowerCase()}`);
  const query = new URLSearchParams({ path: `${DIR}\\${FIRST}`, dir: DIR, name: FIRST });

  await page.goto(`/ui-test.html#/media/${id}?${query}`);
  await expect(page.locator(".media-page img")).toBeVisible();
  await expect(page.locator(".media-page img")).toHaveAttribute("src", /^blob:/);
  await expect(page.locator(".media-page .pill-count")).toHaveText("01 / 03");
  await expect(page.locator(".media-page .head-title")).toContainText("Art Pack");
});
