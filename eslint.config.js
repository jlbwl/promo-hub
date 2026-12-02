const js = require('@eslint/js')
const globals = require('globals')
const pluginVue = require('eslint-plugin-vue')
const tseslint = require('@typescript-eslint/eslint-plugin')
const tsparser = require('@typescript-eslint/parser')
const vueParser = require('vue-eslint-parser')

module.exports = [
  js.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.{js,mjs,cjs,ts}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        WorkerGlobalScope: 'readonly',
      },
      parser: tsparser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      // 通用规则 - 宽松一些，避免过多检查
      // 渐进治理：禁止新增 console 调用，统一使用 @promo/shared/utils/logger（logger.ts 内部已豁免）
      'no-console': 'warn',
      'no-debugger': process.env.NODE_ENV === 'production' ? 'warn' : 'off',
      'no-unused-vars': 'off',
      'no-empty': 'off',
      'no-cond-assign': 'off',
      'no-useless-escape': 'off',
      'no-control-regex': 'off',
      'no-setter-return': 'off',

      // TypeScript规则
      '@typescript-eslint/no-unused-vars': 'off',
      // 类型治理：存量 any 已清零（批次5），显式 any 直接报错阻断 CI，防止回流
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        WorkerGlobalScope: 'readonly',
      },
      parser: vueParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        parser: tsparser,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      // 通用规则 - 宽松一些，避免过多检查
      // 渐进治理：禁止新增 console 调用，统一使用 @promo/shared/utils/logger
      'no-console': 'warn',
      'no-debugger': process.env.NODE_ENV === 'production' ? 'warn' : 'off',
      'no-unused-vars': 'off',
      'no-empty': 'off',
      'no-cond-assign': 'off',
      'no-useless-escape': 'off',
      'no-control-regex': 'off',
      'no-setter-return': 'off',

      // TypeScript规则
      '@typescript-eslint/no-unused-vars': 'off',
      // 类型治理：存量 any 已清零（批次5），显式 any 直接报错阻断 CI，防止回流
      '@typescript-eslint/no-explicit-any': 'error',
      
      // Vue规则
      'vue/multi-word-component-names': 'off',
      'vue/no-v-html': 'off',
      'vue/require-default-prop': 'off',
    },
  },
  {
    // 种子脚本独立运行，console 输出即其日志方式，豁免 no-console
    files: ['**/seeds/**'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    ignores: [
      'node_modules/',
      'dist/',
      'dist_*/',
      '**/*.d.ts',
      'coverage/',
      '.turbo/',
      '.git/',
      'apps/**/dist/',
      'apps/**/dist_*/',
      'apps/**/public/',
      'packages/**/dist/',
      'scripts/',
      // 本地产物/审查资料（不入库），避免不同机器上的本地目录让 lint 结果漂移
      '.audit/',
      '.screenshots/',
      '.trae/',
      '.trae-html-share-packages/',
      '2026-*/',
      'design/',
      'exports/',
      'test-results/',
      'playwright-report/',
      'apps/api/data/',
      'upload-cert.exp',
      'upload-cert.py',
    ],
  },
]
