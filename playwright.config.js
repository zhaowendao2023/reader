import { defineConfig } from "@playwright/test";

// 浏览器版 app（ui-test.html + scripts/ui-mock.js）的端到端测试
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // 场景共享同一份 mock 存储，串行跑避免互相干扰
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:1420",
    // 复用本机已安装的 Chrome，不额外下载浏览器
    channel: "chrome",
    headless: true,
    viewport: { width: 1280, height: 820 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:1420/ui-test.html",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
