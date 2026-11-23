import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response, NextFunction } from 'express'

// 路由层只依赖 auth 中间件的三个令牌操作，mock 掉避免真实 JWT/Redis
vi.mock('../../middleware/auth.js', () => ({
  refreshAuthToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
  blacklistAccessToken: vi.fn(),
}))

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
}))

import { refreshAuthToken, revokeRefreshToken, blacklistAccessToken } from '../../middleware/auth.js'
import logger from '../../utils/logger.js'
import { refreshTokenHandler, logoutHandler } from '../auth.routes.js'

const makeReq = (overrides: Partial<Request> = {}): Request =>
  ({
    body: {},
    headers: {},
    ...overrides,
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as { code: number; message: string; data: unknown }

describe('auth 会话路由容错', () => {
  let next: NextFunction

  beforeEach(() => {
    vi.clearAllMocks()
    next = vi.fn() as unknown as NextFunction
  })

  describe('POST /auth/refresh', () => {
    it('缺少刷新令牌返回 400', async () => {
      const res = makeRes()

      await refreshTokenHandler(makeReq({ body: {} }), res, next)

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('令牌无效返回 401', async () => {
      vi.mocked(refreshAuthToken).mockResolvedValue(null)
      const res = makeRes()

      await refreshTokenHandler(makeReq({ body: { refreshToken: 'bad' } }), res, next)

      expect(res.status).toHaveBeenCalledWith(401)
    })

    it('认证依赖不可用返回 503，而不是伪装成 401', async () => {
      vi.mocked(refreshAuthToken).mockRejectedValue(new Error('redis down'))
      const res = makeRes()

      await refreshTokenHandler(makeReq({ body: { refreshToken: 'tok' } }), res, next)

      expect(res.status).toHaveBeenCalledWith(503)
      expect(logger.error).toHaveBeenCalled()
    })
  })

  describe('POST /auth/logout', () => {
    it('正常登出吊销 refresh token 并把 access token 加入黑名单', async () => {
      const res = makeRes()

      await logoutHandler(
        makeReq({
          body: { refreshToken: 'rt' },
          headers: { authorization: 'Bearer at' },
        }),
        res,
        next
      )

      expect(revokeRefreshToken).toHaveBeenCalledWith('rt')
      expect(blacklistAccessToken).toHaveBeenCalledWith('at')
      expect(jsonPayload(res).code).toBe(0)
    })

    it('缓存操作抛错时由 asyncHandler 兜底，不产生未处理拒绝', async () => {
      vi.mocked(revokeRefreshToken).mockRejectedValue(new Error('redis down'))
      const res = makeRes()

      await logoutHandler(
        makeReq({ body: { refreshToken: 'rt' } }),
        res,
        next
      )

      expect(next).toHaveBeenCalledTimes(1)
      const error = vi.mocked(next).mock.calls[0][0] as { statusCode?: number }
      expect(error.statusCode).toBe(500)
    })
  })
})
