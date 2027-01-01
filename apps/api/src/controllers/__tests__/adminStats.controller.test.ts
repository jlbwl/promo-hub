import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 管理端仪表盘统计口径：渠道数必须与「渠道管理」列表一致，排除团队放单（Q9 已决策）。
 * accountType 列在未迁移环境可能不存在，此时退回原口径，不能让统计整体 500。
 */

const dbMock = vi.hoisted(() => ({ queryOne: vi.fn() }))
const columnMock = vi.hoisted(() => ({ columnExists: vi.fn(async () => true) }))

vi.mock('../../db.js', () => dbMock)
vi.mock('../../data/utils.js', () => columnMock)
vi.mock('../../data/index.js', () => ({
  readAdminByPhone: vi.fn(),
  updateAdmin: vi.fn(),
  readOperationLogs: vi.fn(),
  readOperationLogAdmins: vi.fn(),
  updateProduct: vi.fn(),
}))
vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => ({
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
  }),
  CacheKeys: {},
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
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { getAdminStats } from '../admin.controller.js'

const makeRes = () => {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(payload: unknown) {
      res.body = payload
      return res
    },
  }
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  columnMock.columnExists.mockResolvedValue(true)
  dbMock.queryOne.mockResolvedValue({
    managerCount: '3',
    userCount: '10',
    publishedProductCount: '5',
    totalCommission: '12.345',
  })
})

describe('getAdminStats · 渠道数口径', () => {
  it('accountType 列存在时排除团队放单，并保持数值类型与金额精度', async () => {
    const res = makeRes()

    await getAdminStats({} as Request, res as unknown as Response)

    const sql = String(vi.mocked(dbMock.queryOne).mock.calls[0][0])
    expect(sql).toContain("status = 'active' AND accountType <> 'publisher'")
    expect((res.body as { data: unknown }).data).toEqual({
      managerCount: 3,
      userCount: 10,
      publishedProductCount: 5,
      totalCommission: 12.35,
    })
  })

  it('accountType 列不存在（未迁移环境）：退回原口径，不报错', async () => {
    columnMock.columnExists.mockResolvedValue(false)
    const res = makeRes()

    await getAdminStats({} as Request, res as unknown as Response)

    const sql = String(vi.mocked(dbMock.queryOne).mock.calls[0][0])
    expect(sql).not.toContain('accountType')
    expect((res.body as { data: { managerCount: number } }).data.managerCount).toBe(3)
  })

  it('查询失败：显式返回 500，避免前端把 0 当真实数据', async () => {
    dbMock.queryOne.mockRejectedValue(new Error('db down'))
    const res = makeRes()

    await getAdminStats({} as Request, res as unknown as Response)

    expect(res.statusCode).toBe(500)
    expect((res.body as { message: string }).message).toContain('获取统计数据失败')
  })
})
