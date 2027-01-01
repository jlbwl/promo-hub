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
    // D1 门禁加固：给「最容易长成巨无霸」的后端四目录与三端页面层加复杂度上限。
    // 先全部落为 warn 并实测存量，实测数字登记进 TESTING.md，后续按目录清理后再逐条升 error。
    files: [
      'apps/api/src/{services,data,controllers,utils}/**/*.ts',
      'apps/{admin,manager,user}/src/views/**/*.{ts,vue}',
    ],
    rules: {
      complexity: ['warn', { max: 20 }],
      'max-lines-per-function': ['warn', { max: 200 }],
      'max-params': ['warn', { max: 6 }],
      'max-depth': ['warn', { max: 5 }],
    },
  },
  {
    // 未使用变量：存量只落在 apps/api（migrations 16 处，明细见 TESTING.md 第三节）
    // 与 scripts/test-api.js（1 处）。apps/api/src 已在 D1 清零并放开为 error，
    // 迁移脚本属于一次性历史脚本，仍保持 off。
    // 这里对「已经清零」的前端三端、shared 与 apps/api/src 直接开启为 error，
    // 新增代码一旦留下未使用变量即阻断；apps/api/migrations 属于一次性历史脚本，仍保持 off。
    files: [
      'apps/admin/src/**/*.{ts,vue}',
      'apps/manager/src/**/*.{ts,vue}',
      'apps/user/src/**/*.{ts,vue}',
      'apps/api/src/**/*.ts',
      'packages/shared/src/**/*.{ts,vue}',
    ],
    rules: {
      // 基础规则对 TS 语法会误报，只保留 TS 版本
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
          caughtErrors: 'none',
        },
      ],
    },
  },
  {
    // scripts/ 此前被整体 ignores，等于完全不校验（连语法错误都发现不了）。
    // 现在纳入到「语法 + 基础规则」层面：保留推荐规则里能过的检查，
    // 关闭三类与脚本定位冲突或属于存量的规则，存量数量登记在 TESTING.md。
    files: ['scripts/**/*.{js,mjs,cjs,ts,tsx}'],
    rules: {
      // 独立脚本直接用 console 作为日志输出
      'no-console': 'off',
      // 存量：scripts/migrate-passwords.ts 有 5 处显式 any（迁移脚本，不在本次改动范围）
      '@typescript-eslint/no-explicit-any': 'off',
      // 存量：scripts/test-api.js 有 1 处未使用变量；scripts/ 本次只要求语法层面的校验
      '@typescript-eslint/no-unused-vars': 'off',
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
      // scripts/ 已纳入校验，仅排除下面这个自身语法就坏掉的文件（见该行注释）
      // scripts/diagnose-employees.js：首行为空行、shebang 落在第 2 行，ESLint 报
      // 「'#!' can only be used at the start of a file」，Node 直接执行也会失败。
      // 该文件在 scripts/ 目录内，本次只做门禁与文档改动、不动脚本内容，
      // 因此先从校验中排除；修掉首行空行后请删除这一行，恢复全量校验。
      'scripts/diagnose-employees.js',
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
