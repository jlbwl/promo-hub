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
    logError: vi.fn(),
  },
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: vi.fn(),
}))

vi.mock('../../data/index.js', () => ({}))

import { getCacheService } from '../../services/cache/index.js'
import logger from '../../utils/logger.js'
import { blacklistAccessToken, revokeRefreshToken } from '../auth.js'

const makeCache = (overrides: Record<string, unknown> = {}) => ({
  isRedisAvailable: () => true,
  set: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
  deletePattern: vi.fn(),
  ...overrides,
})

describe('token 操作容错（缓存不可用不抛错）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('blacklistAccessToken：缓存写入失败只告警，返回 false', async () => {
    vi.mocked(getCacheService).mockReturnValue(
      makeCache({ set: vi.fn().mockRejectedValue(new Error('redis down')) }) as never
    )

    await expect(blacklistAccessToken('tok')).resolves.toBe(false)
    expect(logger.warn).toHaveBeenCalled()
  })

  it('revokeRefreshToken：缓存删除失败只告警，返回 false', async () => {
    vi.mocked(getCacheService).mockReturnValue(
      makeCache({ delete: vi.fn().mockRejectedValue(new Error('redis down')) }) as never
    )

    await expect(revokeRefreshToken('rt')).resolves.toBe(false)
    expect(logger.warn).toHaveBeenCalled()
  })

  it('缓存正常时两个操作返回 true', async () => {
    vi.mocked(getCacheService).mockReturnValue(makeCache() as never)

    await expect(blacklistAccessToken('tok')).resolves.toBe(true)
    await expect(revokeRefreshToken('rt')).resolves.toBe(true)
  })
})
