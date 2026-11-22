import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import type { Request } from 'express'

/**
 * 员工子账号授权登录（方案 A）关键失效场景：
 * - 授权码一次性 / 重复使用被拒绝
 * - 换设备（未绑定设备）密码登录被拒绝
 * - 撤销授权后立即失效并下调线
 * - 删除员工显式撤销 refresh token
 * - 员工手机号与普通用户冲突给出可读提示
 */

const dataMocks = vi.hoisted(() => ({
  readEmployeeByPhone: vi.fn(),
  readEmployeeById: vi.fn(),
  readEmployeesByUserId: vi.fn(),
  insertEmployee: vi.fn(),
  deleteEmployee: vi.fn(),
  updateEmployee: vi.fn(),
  readUser: vi.fn(),
  readUserByPhone: vi.fn(),
  bumpEmployeeAuthVersion: vi.fn(),
  insertEmployeeAuthorization: vi.fn(),
  readActiveAuthorizationByCodeHash: vi.fn(),
  readEmployeeAuthorizationById: vi.fn(),
  readEmployeeAuthorizationsByEmployeeId: vi.fn(),
  revokeActiveEmployeeAuthorizations: vi.fn(),
  revokeEmployeeAuthorizationById: vi.fn(),
  consumeAuthorizationAndBindDevice: vi.fn(),
  readActiveEmployeeDevice: vi.fn(),
  readEmployeeDevices: vi.fn(),
  touchEmployeeDevice: vi.fn(),
  revokeEmployeeDeviceById: vi.fn(),
  deleteEmployeeAuthorizationArtifacts: vi.fn(),
  insertEmployeeAuthLog: vi.fn(),
}))

const authMocks = vi.hoisted(() => ({
  generateTokens: vi.fn(),
  revokeAllRefreshTokens: vi.fn(),
}))

const passwordMocks = vi.hoisted(() => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../middleware/auth.js', () => authMocks)
vi.mock('../../utils/password.js', () => passwordMocks)
vi.mock('../../utils/logger.js', () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn(), logRequest: vi.fn() },
  logRequest: vi.fn(),
}))

import {
  batchCreateEmployeeAuthorizations,
  createEmployee,
  deleteEmployeeById,
  employeeLogin,
  exchangeEmployeeAuthorization,
  revokeEmployeeAuthorization,
} from '../employee.controller.js'

type MockResponse = { status: Mock; json: Mock }

const futureIso = new Date(Date.now() + 3600_000).toISOString()

const activeEmployee = (overrides: Record<string, unknown> = {}) => ({
  id: 'emp1',
  userId: 'u1',
  phone: '13800138000',
  password: 'hashed',
  nickname: '员工1',
  status: 'active',
  expiresAt: futureIso,
  authVersion: 1,
  requiresAuthorization: true,
  ...overrides,
})

const activeUser = { id: 'u1', phone: '13900139000', nickname: '主账户', status: 'active' }

function makeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    headers: {},
    body: {},
    params: {},
    socket: {},
    user: { id: 'u1', role: 'user' },
    ...overrides,
  } as unknown as Request
}

function makeRes(): MockResponse {
  return { status: vi.fn().mockReturnThis(), json: vi.fn() }
}

function body(res: MockResponse): Record<string, unknown> {
  return res.json.mock.calls[0][0] as Record<string, unknown>
}

describe('员工授权登录关键场景', () => {
  beforeEach(() => {
    Object.values(dataMocks).forEach((fn) => fn.mockReset())
    authMocks.generateTokens.mockReset().mockResolvedValue({ token: 'access-token', refreshToken: 'refresh-token' })
    authMocks.revokeAllRefreshTokens.mockReset().mockResolvedValue(undefined)
    passwordMocks.verifyPassword.mockReset().mockResolvedValue(true)
    passwordMocks.hashPassword.mockReset().mockResolvedValue('hashed')

    dataMocks.insertEmployeeAuthLog.mockResolvedValue(undefined)
    dataMocks.deleteEmployeeAuthorizationArtifacts.mockResolvedValue(undefined)
    dataMocks.bumpEmployeeAuthVersion.mockResolvedValue(2)
    dataMocks.revokeActiveEmployeeAuthorizations.mockResolvedValue(undefined)
    dataMocks.touchEmployeeDevice.mockResolvedValue(undefined)
    dataMocks.readUserByPhone.mockResolvedValue(null)
  })

  it('授权码一次性：首次核销成功，重复使用被拒绝', async () => {
    dataMocks.readActiveAuthorizationByCodeHash.mockResolvedValue({
      id: 'auth1',
      employeeId: 'emp1',
      userId: 'u1',
      status: 'active',
      expiresAt: futureIso,
    })
    dataMocks.readEmployeeById.mockResolvedValue(activeEmployee())
    dataMocks.readUser.mockResolvedValue(activeUser)
    dataMocks.consumeAuthorizationAndBindDevice
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    const req = makeReq({ body: { code: 'one-time-code', deviceId: 'device-a', deviceName: 'Phone' } })

    const res1 = makeRes()
    await exchangeEmployeeAuthorization(req, res1 as never)
    expect(body(res1).code).toBe(0)
    expect(authMocks.generateTokens).toHaveBeenCalledTimes(1)

    const res2 = makeRes()
    await exchangeEmployeeAuthorization(req, res2 as never)
    expect(body(res2).code).toBe(1)
    expect(String(body(res2).message)).toContain('已被使用')
  })

  it('授权码无效/已过期：不签发 token', async () => {
    dataMocks.readActiveAuthorizationByCodeHash.mockResolvedValue(null)

    const res = makeRes()
    await exchangeEmployeeAuthorization(
      makeReq({ body: { code: 'expired', deviceId: 'device-a' } }),
      res as never
    )

    expect(body(res).code).toBe(1)
    expect(authMocks.generateTokens).not.toHaveBeenCalled()
  })

  it('换设备/未绑定设备：密码登录被拒绝并标记 NEED_AUTHORIZATION', async () => {
    dataMocks.readEmployeeByPhone.mockResolvedValue(activeEmployee())
    dataMocks.readUser.mockResolvedValue(activeUser)

    // 未携带设备标识
    const res1 = makeRes()
    await employeeLogin(
      makeReq({ body: { phone: '13800138000', password: '123456' } }),
      res1 as never
    )
    expect(body(res1).code).toBe(1)
    expect((body(res1).data as { reason?: string })?.reason).toBe('NEED_AUTHORIZATION')
    expect(authMocks.generateTokens).not.toHaveBeenCalled()

    // 携带了设备标识，但服务端没有该设备的绑定记录
    dataMocks.readActiveEmployeeDevice.mockResolvedValue(null)
    const res2 = makeRes()
    await employeeLogin(
      makeReq({ body: { phone: '13800138000', password: '123456', deviceId: 'new-device' } }),
      res2 as never
    )
    expect(body(res2).code).toBe(1)
    expect((body(res2).data as { reason?: string })?.reason).toBe('NEED_AUTHORIZATION')
    expect(authMocks.generateTokens).not.toHaveBeenCalled()
  })

  it('已绑定设备：密码登录成功且 token 携带数据库 authVersion', async () => {
    dataMocks.readEmployeeByPhone.mockResolvedValue(activeEmployee({ authVersion: 3 }))
    dataMocks.readUser.mockResolvedValue(activeUser)
    dataMocks.readActiveEmployeeDevice.mockResolvedValue({ id: 'dev1', employeeId: 'emp1' })

    const res = makeRes()
    await employeeLogin(
      makeReq({ body: { phone: '13800138000', password: '123456', deviceId: 'bound-device' } }),
      res as never
    )

    expect(body(res).code).toBe(0)
    expect(authMocks.generateTokens).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'employee', id: 'emp1', authVersion: '3', deviceId: 'dev1' })
    )
    expect(dataMocks.touchEmployeeDevice).toHaveBeenCalledWith('dev1')
  })

  it('撤销未使用授权码：只让该码失效，不影响已绑定设备会话', async () => {
    dataMocks.readEmployeeAuthorizationById.mockResolvedValue({ id: 'auth1', employeeId: 'emp1' })
    dataMocks.readEmployeeById.mockResolvedValue(activeEmployee())
    dataMocks.revokeEmployeeAuthorizationById.mockResolvedValue(true)

    const res = makeRes()
    await revokeEmployeeAuthorization(
      makeReq({ params: { authorizationId: 'auth1' } }),
      res as never
    )

    expect(body(res).code).toBe(0)
    expect(dataMocks.bumpEmployeeAuthVersion).not.toHaveBeenCalled()
    expect(authMocks.revokeAllRefreshTokens).not.toHaveBeenCalled()
  })

  it('撤销授权：已使用/已撤销的授权不能重复撤销', async () => {
    dataMocks.readEmployeeAuthorizationById.mockResolvedValue({ id: 'auth1', employeeId: 'emp1' })
    dataMocks.readEmployeeById.mockResolvedValue(activeEmployee())
    dataMocks.revokeEmployeeAuthorizationById.mockResolvedValue(false)

    const res = makeRes()
    await revokeEmployeeAuthorization(
      makeReq({ params: { authorizationId: 'auth1' } }),
      res as never
    )

    expect(body(res).code).toBe(1)
    expect(String(body(res).message)).toContain('已使用或已撤销')
    expect(dataMocks.bumpEmployeeAuthVersion).not.toHaveBeenCalled()
  })

  it('删除员工：显式撤销 refresh token 并清理授权/设备记录', async () => {
    dataMocks.readEmployeeById.mockResolvedValue(activeEmployee())
    dataMocks.deleteEmployee.mockResolvedValue(undefined)

    const res = makeRes()
    await deleteEmployeeById(makeReq({ params: { id: 'emp1' } }), res as never)

    expect(body(res).code).toBe(0)
    expect(authMocks.revokeAllRefreshTokens).toHaveBeenCalledWith('employee', 'emp1')
    expect(dataMocks.deleteEmployeeAuthorizationArtifacts).toHaveBeenCalledWith('emp1')
  })

  it('员工手机号与普通用户冲突：给出可读提示且不创建', async () => {
    dataMocks.readEmployeeByPhone.mockResolvedValue(null)
    dataMocks.readUserByPhone.mockResolvedValue({ id: 'u2', phone: '13800138000', status: 'active' })

    const res = makeRes()
    await createEmployee(
      makeReq({ body: { phone: '13800138000', password: '123456', expiresHours: 24 } }),
      res as never
    )

    expect(body(res).code).toBe(1)
    expect(String(body(res).message)).toContain('已注册为普通用户')
    expect(dataMocks.insertEmployee).not.toHaveBeenCalled()
  })

  it('批量生成：每个员工各得一个互不相同的一次性授权码', async () => {
    const employeeIds = ['emp1', 'emp2', 'emp3']
    dataMocks.readEmployeeById.mockImplementation(async (id: string) => activeEmployee({ id, nickname: `员工${id}` }))
    dataMocks.readUser.mockResolvedValue(activeUser)
    dataMocks.insertEmployeeAuthorization.mockResolvedValue(undefined)

    const res = makeRes()
    await batchCreateEmployeeAuthorizations(
      makeReq({ body: { employeeIds } }),
      res as never
    )

    const payload = body(res).data as {
      total: number
      successCount: number
      failedCount: number
      items: Array<{ ok: boolean; code: string; link: string; employeeId: string }>
    }
    expect(body(res).code).toBe(0)
    expect(payload.total).toBe(3)
    expect(payload.successCount).toBe(3)
    expect(payload.failedCount).toBe(0)
    expect(payload.items.every((item) => item.ok)).toBe(true)

    // 每个员工一个码，互不相同（一次性记录的哈希也各不相同）
    const codes = payload.items.map((item) => item.code)
    expect(new Set(codes).size).toBe(3)
    const hashes = dataMocks.insertEmployeeAuthorization.mock.calls.map((call) => call[0].codeHash)
    expect(new Set(hashes).size).toBe(3)
    expect(dataMocks.insertEmployeeAuthorization).toHaveBeenCalledTimes(3)
    // 逐条审计
    expect(dataMocks.insertEmployeeAuthLog).toHaveBeenCalledTimes(3)
  })

  it('批量生成：重复选择会被去重，仅按员工数生成', async () => {
    dataMocks.readEmployeeById.mockImplementation(async (id: string) => activeEmployee({ id, nickname: `员工${id}` }))
    dataMocks.readUser.mockResolvedValue(activeUser)
    dataMocks.insertEmployeeAuthorization.mockResolvedValue(undefined)

    const res = makeRes()
    await batchCreateEmployeeAuthorizations(
      makeReq({ body: { employeeIds: ['emp1', 'emp1', ''] } }),
      res as never
    )

    const payload = body(res).data as { total: number; successCount: number }
    expect(body(res).code).toBe(0)
    expect(payload.total).toBe(1)
    expect(payload.successCount).toBe(1)
    // 去重后仅处理 emp1
    expect(dataMocks.readEmployeeById).toHaveBeenCalledTimes(1)
  })
})
