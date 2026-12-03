import { describe, it, expect, vi, beforeEach } from 'vitest'

// 必须在导入 auth.ts 之前设置（模块加载时强校验密钥）
vi.hoisted(() => {
  process.env.JWT_SECRET = 'test_jwt_secret_0123456789_0123456789'
})

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))

// 按真实键名存取的假缓存：get 返回已反序列化的值（与 CacheService 契约一致）
const store = vi.hoisted(() => new Map<string, string>())

vi.mock('../../services/cache/index.js', () => {
  const api = {
    get: async (key: string) => (store.has(key) ? JSON.parse(store.get(key) as string) : null),
    set: async (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value))
    },
    delete: async (key: string) => {
      store.delete(key)
    },
    isRedisAvailable: () => true,
  }
  return { getCacheService: () => api }
})

const dataMock = vi.hoisted(() => ({
  readAdminById: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMock)

import { generateRefreshToken, refreshAuthToken, type AuthUser } from '../auth.js'

const activeAdmin = (id: string) => ({
  id,
  phone: '13800000000',
  name: '管理员',
  status: 'active',
})

describe('Admin 单设备约束在宽限期内同样生效（P2 修复）', () => {
  beforeEach(() => {
    store.clear()
    vi.clearAllMocks()
    dataMock.readAdminById.mockResolvedValue(activeAdmin('admin_1'))
  })

  it('被新设备顶号后，旧 refresh token 在 60s 宽限期内同样被拒', async () => {
    const admin: AuthUser = { id: 'admin_1', phone: '13800000000', role: 'admin' }

    // 设备 1 登录并刷新一次：产生宽限期条目（refresh_token_grace:A + :tokens）
    const tokenA = await generateRefreshToken(admin)
    const refreshed = await refreshAuthToken(tokenA)
    expect(refreshed).not.toBeNull()
    expect(store.has(`refresh_token_grace:${tokenA}`)).toBe(true)

    // 设备 2 登录：ADMIN_ACTIVE_TOKEN 被顶为 tokenC。
    // JWT 的 iat 精度为秒：跨 1 秒以上签发才能保证 tokenC ≠ tokenA（模拟真实异时登录）
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await generateRefreshToken(admin)
    const activeAfter = store.get('admin_active_token:admin_1')
    expect(activeAfter).not.toBe(JSON.stringify(tokenA))

    // 旧 token 命中宽限期分支：修复前会返回宽限期令牌对，修复后必须拒绝
    await expect(refreshAuthToken(tokenA)).resolves.toBeNull()
  })

  it('未被顶号的 Admin 在宽限期内正常续期', async () => {
    const admin: AuthUser = { id: 'admin_1', phone: '13800000000', role: 'admin' }

    const tokenA = await generateRefreshToken(admin)
    const refreshed = await refreshAuthToken(tokenA)
    expect(refreshed).not.toBeNull()

    // 无新设备登录：旧 token 经宽限期拿到相同的新令牌对（并发请求兼容行为不变）
    const again = await refreshAuthToken(tokenA)
    expect(again).not.toBeNull()
    expect(again!.token).toBe(refreshed!.token)
  })
})
