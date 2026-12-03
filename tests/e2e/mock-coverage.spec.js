import { test, expect } from "./fixtures.js";
import { boot } from "./app.js";

// mock 覆盖巡检：顶层路由逐个走一遍，未实现命令由 fixtures 收尾断言兜住
const ROUTES = ["#/shelf", "#/browse", "#/tags", "#/search?q=a", "#/settings"];

test("mock 覆盖：顶层路由不留未实现命令", async ({ page }) => {
  await boot(page);
  for (const route of ROUTES) {
    await page.goto(`/ui-test.html${route}`);
    await expect(page.locator(".nav-list")).toBeVisible();
    await expect(page.locator("#app")).not.toBeEmpty();
  }
});
