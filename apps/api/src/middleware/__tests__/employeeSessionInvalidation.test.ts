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
  },
}))

// 缓存层：不命中黑名单，模拟 Redis 正常
vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => ({
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
    isRedisAvailable: () => true,
  }),
}))

const dataMock = vi.hoisted(() => ({
  readEmployeeById: vi.fn(),
  readUser: vi.fn(),
  readManager: vi.fn(),
  readAdminById: vi.fn(),
  readEmployeeIdsByUserId: vi.fn(),
  bumpEmployeeAuthVersion: vi.fn(),
  readActiveEmployeeDeviceById: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMock)

import { generateAuthToken, requireAuth } from '../auth.js'

function makeReq(token: string): Request {
  return {
    headers: { authorization: `Bearer ${token}` },
    method: 'GET',
    originalUrl: '/api/employee/orders',
    ip: '127.0.0.1',
    socket: {},
  } as unknown as Request
}

function makeRes(): { status: Mock; json: Mock } {
  return { status: vi.fn().mockReturnThis(), json: vi.fn() }
}

function employeeToken(authVersion = '1', deviceId: string | undefined = 'dev-1'): string {
  return generateAuthToken({
    id: 'emp1',
    phone: '13800138000',
    role: 'employee',
    nickname: '员工1',
    userId: 'u1',
    authVersion,
    deviceId,
  })
}

const employeeRecord = (overrides: Record<string, unknown> = {}) => ({
  id: 'emp1',
  userId: 'u1',
  status: 'active',
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  authVersion: 1,
  ...overrides,
})

describe('员工会话即时失效', () => {
  let next: NextFunction & Mock

  beforeEach(() => {
    vi.clearAllMocks()
    next = vi.fn() as NextFunction & Mock
    dataMock.readUser.mockResolvedValue({ id: 'u1', phone: '13900139000', status: 'active' })
    dataMock.readManager.mockResolvedValue(null)
    dataMock.readAdminById.mockResolvedValue(null)
    dataMock.readActiveEmployeeDeviceById.mockReset()
    dataMock.readActiveEmployeeDeviceById.mockResolvedValue({ id: 'dev-1', employeeId: 'emp1' })
  })

  it('主账户被禁用：员工已建立的 access 会话下一次请求即 401', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord())
    dataMock.readUser.mockResolvedValue({ id: 'u1', phone: '13900139000', status: 'disabled' })

    const res = makeRes()
    await requireAuth(makeReq(employeeToken()), res as unknown as Response, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('授权被撤销/设备解绑（版本递增）：旧 access token 立即失效', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord({ authVersion: 2 }))

    const res = makeRes()
    await requireAuth(makeReq(employeeToken('1')), res as unknown as Response, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('员工被停用：会话立即失效', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord({ status: 'inactive' }))

    const res = makeRes()
    await requireAuth(makeReq(employeeToken()), res as unknown as Response, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('主账户正常且版本一致：放行并挂载员工身份', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord())

    const req = makeReq(employeeToken())
    const res = makeRes()
    await requireAuth(req, res as unknown as Response, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(req.user?.id).toBe('emp1')
    expect(req.user?.role).toBe('employee')
  })

  it('强制切换：未携带设备标识的旧员工 token 立即失效', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord())

    // 模拟旧密码登录签发的 token：有版本号但没有设备标识
    const legacyToken = generateAuthToken({
      id: 'emp1',
      phone: '13800138000',
      role: 'employee',
      nickname: '员工1',
      userId: 'u1',
      authVersion: '1',
    })
    const res = makeRes()
    await requireAuth(makeReq(legacyToken), res as unknown as Response, next)

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('多设备互不影响：解绑设备 A 只让 A 的会话失效，B 仍可访问', async () => {
    dataMock.readEmployeeById.mockResolvedValue(employeeRecord())
    dataMock.readActiveEmployeeDeviceById.mockImplementation(async (deviceId: string) => (
      deviceId === 'dev-a' ? null : { id: deviceId, employeeId: 'emp1' }
    ))

    const resA = makeRes()
    await requireAuth(makeReq(employeeToken('1', 'dev-a')), resA as unknown as Response, next)
    expect(resA.status).toHaveBeenCalledWith(401)

    const nextB = vi.fn()
    const resB = makeRes()
    await requireAuth(makeReq(employeeToken('1', 'dev-b')), resB as unknown as Response, nextB)
    expect(nextB).toHaveBeenCalledTimes(1)
    expect(resB.status).not.toHaveBeenCalled()
  })
})
