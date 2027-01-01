import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dbMock = vi.hoisted(() => ({ queryOne: vi.fn() }))
const dataMock = vi.hoisted(() => ({
  readAdminByPhone: vi.fn(),
  updateAdmin: vi.fn(),
  readOperationLogs: vi.fn(),
  readOperationLogAdmins: vi.fn(),
  updateProduct: vi.fn(),
}))
const cacheMock = vi.hoisted(() => ({
  delete: vi.fn(async () => undefined),
  deletePattern: vi.fn(async () => undefined),
}))

vi.mock('../../db.js', () => dbMock)
vi.mock('../../data/index.js', () => dataMock)
vi.mock('../../services/cache/index.js', () => ({
  getCacheService: vi.fn(() => cacheMock),
  CacheKeys: { PRODUCT_DETAIL: (id: string) => `product:${id}` },
}))
vi.mock('../../middleware/auth.js', () => ({
  generateTokens: vi.fn(),
  revokeAllRefreshTokens: vi.fn(),
}))
vi.mock('../../utils/sms.js', () => ({
  generateSmsCode: vi.fn(),
  saveSmsCode: vi.fn(),
  verifySmsCode: vi.fn(),
  deleteSmsCode: vi.fn(),
  sendSmsCode: vi.fn(),
}))
vi.mock('../../utils/smsScene.js', () => ({ resolveSmsSendScene: vi.fn() }))
vi.mock('../../utils/password.js', () => ({ hashPassword: vi.fn(), verifyPassword: vi.fn() }))
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn(async () => undefined) }))
vi.mock('../../utils/auditDetail.js', () => ({
  buildAuditDetail: vi.fn((input) => JSON.stringify(input)),
  maskPhone: vi.fn((phone: string) => phone),
}))
vi.mock('../../utils/operationLogQuery.js', () => ({ parseOperationLogFilters: vi.fn() }))
vi.mock('../../utils/textInput.js', () => ({ validatePlainText: vi.fn(() => '') }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { adminUpdateProductPrepayRatio } from '../admin.controller.js'

const makeRes = () => {
  const res = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const makeReq = (id: string, prepayRatio: unknown) =>
  ({
    params: { id },
    body: { prepayRatio },
    user: { id: 'a1', phone: '13900139000', role: 'admin' },
  }) as unknown as Request

beforeEach(() => {
  vi.clearAllMocks()
})

describe('后台设置预付比例：团队放单产品禁止预付', () => {
  it('publisher 产品返回 400，且不写库、不写审计', async () => {
    dbMock.queryOne.mockResolvedValue({
      id: 'p1',
      title: '放单产品',
      prepayRatio: 0,
      ownerType: 'publisher',
    })
    const res = makeRes()

    await adminUpdateProductPrepayRatio(makeReq('p1', 30), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: '团队放单产品不支持预付' })
    )
    expect(dataMock.updateProduct).not.toHaveBeenCalled()
  })

  it('普通经理产品仍可设置预付比例', async () => {
    dbMock.queryOne.mockResolvedValue({
      id: 'p2',
      title: '经理产品',
      prepayRatio: 0,
      ownerType: 'manager',
    })
    dataMock.updateProduct.mockResolvedValue(undefined)
    const res = makeRes()

    await adminUpdateProductPrepayRatio(makeReq('p2', 30), res)

    expect(dataMock.updateProduct).toHaveBeenCalledWith('p2', { prepayRatio: 30 })
    expect(res.status).not.toHaveBeenCalledWith(400)
  })
})
