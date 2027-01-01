import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      // user 端源码存在 `@/composables/*` 自引用，需在 shared 之前精确映射，否则测试无法加载
      '@/composables/useLocalStorage': resolve(__dirname, './apps/user/src/composables/useLocalStorage'),
      // manager 端组件同样存在 `@/composables/*` 自引用
      '@/composables/useIsMobile': resolve(__dirname, './apps/manager/src/composables/useIsMobile'),
      // manager 端组件里存在 `@/components/*` 自引用
      '@/components': resolve(__dirname, './apps/manager/src/components'),
      '@': resolve(__dirname, './packages/shared/src'),
      '@promo/admin': resolve(__dirname, './apps/admin/src'),
      '@promo/manager': resolve(__dirname, './apps/manager/src'),
      '@promo/user': resolve(__dirname, './apps/user/src'),
      '@promo/shared': resolve(__dirname, './packages/shared/src')
    }
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    include: ['**/*.{test,spec}.{js,ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', 'tests/settlement/**'],
    setupFiles: ['./test-setup.ts', './apps/api/test-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: [
        'packages/shared/src/types/**/*.ts',
        'packages/shared/src/utils/**/*.ts',
        'apps/api/src/utils/**/*.ts',
        'apps/api/src/services/**/*.ts',
        'apps/api/src/data/**/*.ts',
        'apps/api/src/controllers/**/*.ts',
        // 2026-12-02 评估 P2：middleware 与前端页面层原先不在度量范围内，导致
        // 「覆盖率 50% 达标」与真实可信度脱钩。这里只纳入度量，不靠补测刷数字。
        'apps/api/src/middleware/**/*.ts',
        'apps/{admin,manager,user}/src/components/**/*.{ts,vue}',
        'apps/{admin,manager,user}/src/views/**/*.{ts,vue}',
        'apps/{admin,manager,user}/src/composables/**/*.ts',
        'apps/{admin,manager,user}/src/layouts/**/*.{ts,vue}',
        'apps/{admin,manager,user}/src/router/**/*.ts'
      ],
      exclude: [
        '**/*.d.ts',
        '**/node_modules/**',
        '**/dist/**',
        '**/*.test.{js,ts,tsx}',
        '**/__tests__/**'
      ],
      // 覆盖率门禁：2027-01-01 起把 middleware/ 与三端前端页面层（components/views/
      // composables/layouts/router）纳入统计。这批目录存量测试很少，计入后全局水位必然下降，
      // 因此阈值同步下调到「新实测水位 - 2 点」作为基线，先保证口径真实、门禁不假红。
      // 实测对比：纳入前 语句 66.49% / 分支 56.57% / 函数 69.12% / 行 67.80%；
      //          纳入后 语句 58.03% / 分支 50.45% / 函数 47.78% / 行 58.97%。
      // 棘轮：阈值只允许上调、不允许下调；补测抬高水位后需同步上调这里的数字。
      thresholds: {
        statements: 56,
        branches: 48,
        functions: 46,
        lines: 56
      }
    }
  }
})
