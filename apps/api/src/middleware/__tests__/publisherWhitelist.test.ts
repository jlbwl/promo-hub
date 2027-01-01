import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import type { Request, Response, NextFunction } from 'express'

// 必须在导入 auth.ts 之前设置（模块加载时强校验密钥）
vi.hoisted(() => {
  process.env.JWT_SECRET = 'test_jwt_secret_0123456789_0123456789'
  process.env.SESSION_SECRET = 'test_session_secret_0123456789_0123456789'
})

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

const cacheMock = vi.hoisted(() => ({
  get: vi.fn(async () => null),
  set: vi.fn(async () => undefined),
  delete: vi.fn(async () => undefined),
  isRedisAvailable: () => true,
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: vi.fn(() => cacheMock),
}))

const dataMock = vi.hoisted(() => ({
  readUser: vi.fn(),
  readManager: vi.fn(),
  readAdminById: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMock)

import jwt from 'jsonwebtoken'
import { requireFullManager, requireManager } from '../auth.js'

const makeRes = (): Response =>
  ({
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }) as unknown as Response

function makeReq(accountType?: 'manager' | 'publisher', role: 'manager' | 'admin' | 'user' = 'manager') {
  const token = jwt.sign(
    { id: 'm1', phone: '13900000000', role, ...(accountType ? { accountType } : {}), type: 'access' },
    process.env.JWT_SECRET as string
  )
  return {
    headers: { authorization: `Bearer ${token}` },
    user: undefined,
  } as unknown as Request
}

describe('团队放单白名单中间件 requireFullManager', () => {
  let next: NextFunction & Mock

  beforeEach(() => {
    vi.clearAllMocks()
    next = vi.fn() as NextFunction & Mock
    dataMock.readManager.mockImplementation(async (id: string) => ({
      id,
      phone: '13900000000',
      status: 'active',
      accountType: 'publisher',
    }))
    dataMock.readAdminById.mockImplementation(async (id: string) => ({
      id,
      phone: '13700000000',
      name: '管理员',
      status: 'active',
    }))
  })

  it('团队放单访问受保护入口返回 403（AI 工作台/批量下架/线索/收藏/导出）', async () => {
    const req = makeReq('publisher')
    const res = makeRes()

    await requireFullManager(req, res, next)

    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 403, message: '团队放单账号不支持该操作' })
    )
    expect(next).not.toHaveBeenCalled()
  })

  it('普通渠道经理放行', async () => {
    dataMock.readManager.mockImplementation(async (id: string) => ({
      id,
      phone: '13900000000',
      status: 'active',
      accountType: 'manager',
    }))
    const req = makeReq('manager')
    const res = makeRes()

    await requireFullManager(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
    expect(req.user?.accountType).toBe('manager')
  })

  it('渠道经理降级为团队放单后旧 Access Token 立即失效', async () => {
    const req = makeReq('manager')
    const res = makeRes()

    await requireFullManager(req, res, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 401, message: '账号身份已变更，请重新登录' })
    )
    expect(next).not.toHaveBeenCalled()
  })

  it('经理降级为普通用户后不能继续访问经理入口', async () => {
    dataMock.readManager.mockImplementation(async (id: string) => ({
      id,
      phone: '13900000000',
      status: 'active',
      role: 'user',
      accountType: 'manager',
    }))
    const req = makeReq('manager')
    const res = makeRes()

    await requireManager(req, res, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('管理员不受团队放单白名单影响', async () => {
    const req = makeReq(undefined, 'admin')
    const res = makeRes()

    await requireFullManager(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(req.user?.role).toBe('admin')
  })

  it('requireManager 仍放行团队放单：白名单差异只来自 requireFullManager', async () => {
    const req = makeReq('publisher')
    const res = makeRes()

    await requireManager(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(req.user?.accountType).toBe('publisher')
  })
})
