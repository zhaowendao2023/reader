import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite';
import { NaiveUiResolver } from 'unplugin-vue-components/resolvers'
import { resolve } from 'path'
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [
    vue(),
    AutoImport({
      imports: [
        'vue',
        'vue-router',
        'pinia'
      ],
      dirs: ['src/utils/bookData.js'],
      resolvers: [
        NaiveUiResolver()
      ],
    }),
    Components({
      resolvers: [
        NaiveUiResolver()
      ]
    })
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
        protocol: "ws",
        host,
        port: 1421,
      }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      // 端到端测试的产物目录也不该触发整页 reload
      ignored: ["**/src-tauri/**", "**/test-results/**", "**/playwright-report/**"],
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src') // 关键配置
    }
  },
  assetsInclude: ['**/*.wasm'],
  // Vitest 复用这份配置：只跑纯逻辑单测，不进浏览器
  test: {
    include: ['tests/unit/**/*.test.js'],
    environment: 'node'
  }
}));
