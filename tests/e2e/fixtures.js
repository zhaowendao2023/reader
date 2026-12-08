import { test as base, expect } from "@playwright/test";

// 每个用例收尾统一检查：页面无运行时错误、mock 无未实现命令
export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      // 404 之类的资源加载失败属于网络噪音，不算页面运行时报错
      if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    });

    await use(page);

    const unhandled = await page
      .evaluate(() => window.__UI_MOCK__?.unhandled ?? [])
      .catch(() => []);
    // 用例显式声明「这次会打日志的错误」（例如注入失败的路径）：
    //   test.info().annotations.push({ type: "allow-console-error", description: "..." })
    const allowed = testInfo.annotations
      .filter((a) => a.type === "allow-console-error")
      .map((a) => a.description);
    const unexpected = errors.filter((e) => !allowed.some((p) => e.includes(p)));
    expect.soft(unexpected, "页面运行时报错").toEqual([]);
    expect.soft(unhandled, "存在未实现的 mock 命令").toEqual([]);
  },
});

export { expect };
