import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'

/**
 * 后台「一键开通放单资格」路由级回归。
 *
 * 关注三件事：
 * 1. 仅管理员可用（无 token 401、用户/经理 token 403）；
 * 2. 开通成功必须写审核留痕（operation_logs，targetType=managerApplication）；
 * 3. 服务层的重复开通等业务冲突按原状态码透出，不被包装成 500。
 */

vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readManager: vi.fn(),
  readAdminById: vi.fn(),
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => ({
    isRedisAvailable: () => false,
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
  }),
}))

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

const serviceMock = vi.hoisted(() => ({
  openForUser: vi.fn(),
  getSelf: vi.fn(),
  issueWorkbenchTicket: vi.fn(),
  setStatusByManagerId: vi.fn(),
  listPublishers: vi.fn(),
  getManagerQuota: vi.fn(),
}))

const auditMock = vi.hoisted(() => ({ logAdminOperation: vi.fn(async () => undefined) }))

vi.mock('../../services/PublisherAccountService.js', () => ({
  publisherAccountService: serviceMock,
}))
vi.mock('../../utils/auditLog.js', () => auditMock)

import { readAdminById, readManager, readUser } from '../../data/index.js'
import publisherRoutes from '../publisher.routes.js'

const JWT_SECRET = process.env.JWT_SECRET as string

function accessToken(id: string, role: 'admin' | 'manager' | 'user', nickname?: string): string {
  return jwt.sign(
    { id, phone: '13800000000', role, ...(nickname ? { nickname } : {}), type: 'access' },
    JWT_SECRET,
    { expiresIn: '1h' }
  )
}

let server: http.Server
let baseUrl = ''

async function request(
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {}
): Promise<{ status: number; body: { code?: number; message?: string; data?: unknown } }> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? '' : JSON.stringify(options.body)
    const req = http.request(
      `${baseUrl}${path}`,
      {
        method,
        headers: {
          'content-type': 'application/json',
          ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        },
      },
      (res) => {
        let raw = ''
        res.on('data', (chunk) => (raw += chunk))
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : {} })
        })
      }
    )
    req.on('error', reject)
    req.end(payload)
  })
}

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use(publisherRoutes)
  // 与 app.ts 的错误出口同构：AppError 按自带状态码返回，便于断言 409 等业务冲突
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ code: err.code, message: err.message })
      return
    }
    res.status(500).json({ code: 500, message: 'internal error' })
  })
  server = http.createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readAdminById).mockResolvedValue({
    id: 'a1',
    phone: '13900000000',
    name: '管理员A',
    role: 'admin',
    status: 'active',
  } as never)
  vi.mocked(readUser).mockResolvedValue({
    id: 'u1',
    phone: '13800138000',
    nickname: '用户A',
    status: 'active',
  } as never)
  vi.mocked(readManager).mockResolvedValue({
    id: 'm1',
    phone: '13800138000',
    name: '经理A',
    teamName: '华东',
    status: 'active',
    role: 'manager',
    accountType: 'manager',
  } as never)
  serviceMock.openForUser.mockResolvedValue({
    userId: 'u1',
    managerId: 'm_pub',
    applicationId: 'ma_1',
    phone: '13800138000',
  })
  serviceMock.listPublishers.mockResolvedValue({ list: [], total: 0 })
  serviceMock.getManagerQuota.mockResolvedValue({
    accountType: 'publisher',
    quota: 1,
    productCount: 1,
    remaining: 0,
    canCreate: false,
  })
})

describe('POST /admin/publishers 鉴权', () => {
  it('无 token：401，不触达服务层', async () => {
    const result = await request('POST', '/admin/publishers', { body: { userId: 'u1' } })

    expect(result.status).toBe(401)
    expect(serviceMock.openForUser).not.toHaveBeenCalled()
  })

  it('用户 token：403，不触达服务层', async () => {
    const result = await request('POST', '/admin/publishers', {
      token: accessToken('u1', 'user'),
      body: { userId: 'u1' },
    })

    expect(result.status).toBe(403)
    expect(serviceMock.openForUser).not.toHaveBeenCalled()
  })

  it('经理 token：403，不触达服务层', async () => {
    const result = await request('POST', '/admin/publishers', {
      token: accessToken('m1', 'manager'),
      body: { userId: 'u1' },
    })

    expect(result.status).toBe(403)
    expect(serviceMock.openForUser).not.toHaveBeenCalled()
  })

  it('缺少 userId：400', async () => {
    const result = await request('POST', '/admin/publishers', {
      token: accessToken('a1', 'admin', '管理员A'),
      body: { remark: '已核验营业执照与法人身份' },
    })

    expect(result.status).toBe(400)
    expect(serviceMock.openForUser).not.toHaveBeenCalled()
  })

  it('缺少核验备注：400，不触达服务层', async () => {
    const result = await request('POST', '/admin/publishers', {
      token: accessToken('a1', 'admin', '管理员A'),
      body: { userId: 'u1', remark: '   ' },
    })

    expect(result.status).toBe(400)
    expect(result.body.message).toBe('请填写核验备注')
    expect(serviceMock.openForUser).not.toHaveBeenCalled()
  })
})

describe('POST /admin/publishers 开通与留痕', () => {
  it('管理员开通成功：调用服务层并写审核留痕（targetType=managerApplication）', async () => {
    const result = await request('POST', '/admin/publishers', {
      token: accessToken('a1', 'admin', '管理员A'),
      body: { userId: 'u1', remark: '已核验营业执照与法人身份' },
    })

    expect(result.status).toBe(200)
    // access token 链路不带 nickname，审核人沿用「入驻审核」同一口径：昵称缺失时落手机号
    expect(serviceMock.openForUser).toHaveBeenCalledWith({
      userId: 'u1',
      remark: '已核验营业执照与法人身份',
      handledBy: '13800000000',
    })
    expect(auditMock.logAdminOperation).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'a1' }) }),
      expect.objectContaining({
        operationType: 'create',
        targetType: 'managerApplication',
        targetId: 'ma_1',
        reason: '后台对已有用户一键开通放单资格',
        detail: expect.stringContaining('已核验营业执照与法人身份'),
      })
    )
  })

  it('重复开通（服务层 409）：状态码透出，且不写留痕', async () => {
    serviceMock.openForUser.mockRejectedValue(
      new AppError('该用户已开通放单资格，无需重复开通', ErrorCode.CONFLICT, HttpStatus.CONFLICT)
    )

    const result = await request('POST', '/admin/publishers', {
      token: accessToken('a1', 'admin', '管理员A'),
      body: { userId: 'u1', remark: '已核验营业执照与法人身份' },
    })

    expect(result.status).toBe(409)
    expect(result.body.message).toBe('该用户已开通放单资格，无需重复开通')
    expect(auditMock.logAdminOperation).not.toHaveBeenCalled()
  })
})

describe('GET /publishers/me/quota 放单名额', () => {
  it('无 token：401', async () => {
    const result = await request('GET', '/publishers/me/quota')

    expect(result.status).toBe(401)
    expect(serviceMock.getManagerQuota).not.toHaveBeenCalled()
  })

  it('用户端 token：403（放单名额只给经理端会话查）', async () => {
    const result = await request('GET', '/publishers/me/quota', {
      token: accessToken('u1', 'user'),
    })

    expect(result.status).toBe(403)
    expect(serviceMock.getManagerQuota).not.toHaveBeenCalled()
  })

  it('经理 token：按登录态经理 ID 返回 canCreate', async () => {
    const result = await request('GET', '/publishers/me/quota', {
      token: accessToken('m1', 'manager'),
    })

    expect(result.status).toBe(200)
    expect(serviceMock.getManagerQuota).toHaveBeenCalledWith('m1')
    expect(result.body.data).toMatchObject({ accountType: 'publisher', canCreate: false })
  })

  it('管理员 token：403（没有经理身份）', async () => {
    const result = await request('GET', '/publishers/me/quota', {
      token: accessToken('a1', 'admin', '管理员A'),
    })

    expect(result.status).toBe(403)
    expect(serviceMock.getManagerQuota).not.toHaveBeenCalled()
  })
})
describe('GET /admin/publishers 放单者列表', () => {
  it('无 token：401，不触达服务层', async () => {
    const result = await request('GET', '/admin/publishers')

    expect(result.status).toBe(401)
    expect(serviceMock.listPublishers).not.toHaveBeenCalled()
  })

  it('经理 token：403，不触达服务层', async () => {
    const result = await request('GET', '/admin/publishers', {
      token: accessToken('m1', 'manager'),
    })

    expect(result.status).toBe(403)
    expect(serviceMock.listPublishers).not.toHaveBeenCalled()
  })

  it('管理员：按分页参数返回列表（默认 1 / 20）', async () => {
    serviceMock.listPublishers.mockResolvedValue({
      list: [
        {
          managerId: 'm_pub',
          userId: 'u1',
          phoneMasked: '138****8000',
          userName: '团队A',
          source: 'manual',
          openedAt: '2026-12-31 10:00:00',
          enabledAt: '2026-12-31 10:00:00',
          status: 'active',
          products: [],
        },
      ],
      total: 1,
    })

    const result = await request('GET', '/admin/publishers', {
      token: accessToken('a1', 'admin', '管理员A'),
    })

    expect(result.status).toBe(200)
    expect(serviceMock.listPublishers).toHaveBeenCalledWith({ page: 1, pageSize: 20 })
    const data = result.body.data as { list: unknown[]; total: number; page: number; pageSize: number }
    expect(data.total).toBe(1)
    expect(data.page).toBe(1)
    expect(data.pageSize).toBe(20)
  })
})
