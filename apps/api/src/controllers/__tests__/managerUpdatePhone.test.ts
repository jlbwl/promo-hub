/**
 * 管理端「修改渠道手机号」：校验号码格式、目标渠道存在性与唯一性，并写审计日志。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../data/index.js', () => ({
  readManagers: vi.fn(),
  readManager: vi.fn(),
  readManagerByPhone: vi.fn(),
  readUsers: vi.fn(),
  insertManager: vi.fn(),
  updateManager: vi.fn(),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../middleware/auth.js', () => ({
  generateTokens: vi.fn(),
  revokeAllRefreshTokens: vi.fn(),
}))

vi.mock('../../utils/sms.js', () => ({
  sendSmsCode: vi.fn(),
  generateSmsCode: vi.fn(),
  saveSmsCode: vi.fn(),
  verifySmsCode: vi.fn(),
  deleteSmsCode: vi.fn(),
}))

vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(),
  verifyPassword: vi.fn(),
}))

vi.mock('../../services/TeamNameService.js', () => ({ renameTeamName: vi.fn() }))

vi.mock('../../services/ManagerService.js', () => ({ managerService: {} }))

vi.mock('../../services/DeletionGuardService.js', () => ({
  getManagerDeletionBlockers: vi.fn(),
  formatDeletionBlockedMessage: vi.fn(),
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: vi.fn(() => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() })),
}))

import { readManager, updateManager } from '../../data/index.js'
import { queryOne } from '../../db.js'
import { logAdminOperation } from '../../utils/auditLog.js'
import { updateManagerPhone } from '../manager.controller.js'

const mockReadManager = vi.mocked(readManager)
const mockUpdateManager = vi.mocked(updateManager)
const mockQueryOne = vi.mocked(queryOne)
const mockLogAdminOperation = vi.mocked(logAdminOperation)

const managerRow = {
  id: 'm_1',
  name: '渠道A',
  username: '渠道A',
  teamName: '渠道A',
  password: 'hashed',
  phone: '13800138000',
  role: 'manager',
  status: 'active',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const makeReq = (body: Record<string, unknown>, id = 'm_1'): Request =>
  ({ params: { id }, body, query: {} }) as unknown as Request

const bodyOf = (res: ReturnType<typeof makeRes>) =>
  res.json.mock.calls[0]?.[0] as { code?: number; message?: string; data?: { phone?: string } }

const run = async (body: Record<string, unknown>) => {
  const res = makeRes()
  await updateManagerPhone(makeReq(body), res)
  return { res, body: bodyOf(res) }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockReadManager.mockResolvedValue(managerRow as never)
  mockQueryOne.mockResolvedValue(null)
  mockUpdateManager.mockResolvedValue(undefined)
})

describe('updateManagerPhone', () => {
  it('手机号为空时返回 400，不写库', async () => {
    const { res, body } = await run({ phone: '  ' })

    expect(res.status).toHaveBeenCalledWith(400)
    expect(body.message).toContain('手机号不能为空')
    expect(mockUpdateManager).not.toHaveBeenCalled()
  })

  it('手机号格式不合法时返回 400，不写库', async () => {
    const { res, body } = await run({ phone: '123456' })

    expect(res.status).toHaveBeenCalledWith(400)
    expect(body.message).toContain('正确的手机号')
    expect(mockUpdateManager).not.toHaveBeenCalled()
  })

  it('渠道不存在时返回 404', async () => {
    mockReadManager.mockResolvedValueOnce(null)

    const { res, body } = await run({ phone: '13900139000' })

    expect(res.status).toHaveBeenCalledWith(404)
    expect(body.message).toContain('经理不存在')
    expect(mockUpdateManager).not.toHaveBeenCalled()
  })

  it('号码已被其他渠道占用时返回 409，不写库', async () => {
    mockQueryOne.mockResolvedValueOnce({ id: 'm_2' } as never)

    const { res, body } = await run({ phone: '13900139000' })

    expect(res.status).toHaveBeenCalledWith(409)
    expect(body.message).toContain('已被其他渠道使用')
    expect(mockUpdateManager).not.toHaveBeenCalled()
  })

  it('校验通过后去除首尾空格并更新手机号，审计日志脱敏', async () => {
    const { res, body } = await run({ phone: ' 13900139000 ' })

    expect(mockUpdateManager).toHaveBeenCalledWith('m_1', { phone: '13900139000' })
    expect(body.data?.phone).toBe('13900139000')
    expect(body.message).toBe('更新成功')

    const auditArg = mockLogAdminOperation.mock.calls[0]?.[1] as { detail?: string }
    expect(auditArg.detail).toContain('139****9000')
    expect(auditArg.detail).not.toContain('13900139000')
    expect(auditArg.detail).not.toContain('13800138000')
    expect(res.status).not.toHaveBeenCalled()
  })

  it('并发改号撞唯一索引时返回 409 而非 500', async () => {
    mockUpdateManager.mockRejectedValueOnce(
      Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY', errno: 1062 })
    )

    const { res, body } = await run({ phone: '13900139000' })

    expect(res.status).toHaveBeenCalledWith(409)
    expect(body.message).toContain('已被其他渠道使用')
  })
})
