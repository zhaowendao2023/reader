import { expect } from "./fixtures.js";

// 打开 ui-test.html（先注入 mock，再加载前端），等外壳渲染完成
export async function boot(page) {
  await page.goto("/ui-test.html");
  await page.waitForFunction(() => window.__UI_MOCK__?.ready === true);
  await expect(page.locator(".nav-list")).toBeVisible();
}

// 等 mock 的库索引真的落库（扫描是异步的，界面渲染完成不等于写入完成）
export async function waitForLibrary(page) {
  await page.waitForFunction(
    async () => {
      const rows = await window.__TAURI_INTERNALS__.invoke("list_items", {});
      return Array.isArray(rows) && rows.length > 0;
    },
    undefined,
    { timeout: 15_000 }
  );
}

// 先进主界面的漫画聚合跑一次扫描并等落库，再切到目标路由
export async function visit(page, hash) {
  await boot(page);
  await page.locator(".hub-card--comic").click();
  await expect(page.locator(".home-page .book-cell").first()).toBeVisible();
  await waitForLibrary(page);
  await page.evaluate((target) => {
    window.location.hash = target;
  }, hash);
  await expect(page.locator(".nav-list")).toBeVisible();
}
