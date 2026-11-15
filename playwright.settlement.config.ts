import { defineConfig } from '@playwright/test'

/**
 * 一期线下结算前端实测专用配置
 *
 * 复用本机已启动的 dev server：
 * - 经理端 http://localhost:3002/manager/
 * - 管理端 http://localhost:3001/admin/
 * API 全部由 tests/settlement/mock.ts 路由拦截，不依赖后端与数据库。
 */
export default defineConfig({
  testDir: './tests/settlement',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    headless: true,
    actionTimeout: 10_000,
    navigationTimeout: 25_000,
    screenshot: 'only-on-failure',
  },
})
