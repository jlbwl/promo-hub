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
        'apps/api/src/controllers/**/*.ts'
      ],
      exclude: [
        '**/*.d.ts',
        '**/node_modules/**',
        '**/dist/**',
        '**/*.test.{js,ts,tsx}',
        '**/__tests__/**'
      ],
      // 覆盖率门禁：已纳入 data/、controllers/，阈值按实测水位保留 3–5 点缓冲。
      // 2026-12-02 实测（含新增目录）：语句 54.60% / 分支 46.54% / 函数 54.88% / 行 55.86%。
      thresholds: {
        statements: 50,
        branches: 42,
        functions: 51,
        lines: 51
      }
    }
  }
})
