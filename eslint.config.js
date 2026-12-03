import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'

// 只查会出错的规则：仓库没有格式化器，底座用 essential；no-undef 因自动导入必然误报而关闭。
export default [
  {
    ignores: [
      'dist/**',
      'src-tauri/**',
      'node_modules/**',
      'scripts/chrome-profile/**',
      'test-results/**',
      'playwright-report/**',
      // 上游/第三方代码
      'src/js/epub.js',
      'src/js/mobi.js',
      'src/js/epubcfi.js',
      'src/js/vendor/**',
    ],
  },
  js.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    files: ['**/*.js', '**/*.mjs', '**/*.vue'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'vue/multi-word-component-names': 'off',
    },
  },
]
