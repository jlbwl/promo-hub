import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 内部佣金/结算摘要：
 * - 只接受合法 userId，查无此号返回 6009 且仍写审计；
 * - 汇总与近期明细只来自现有订单表，返回字段不含手机号/姓名/资金号；
 * - 每次查询写 ai_commission_audits（keyId、渠道、目标、结果、条数、金额、IP）；
 * - 限流按 keyId 与目标用户双维度，命中后不查库；
 * - 审计写入失败不返回数据（资金查询必须留痕）。
 */

const h = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  getUserOrderStats: vi.fn(),
  readRecentOrdersForUser: vi.fn(),
  incrementCounter: vi.fn(),
}))

vi.mock('../../../db.js', () => ({ query: h.query, queryOne: h.queryOne }))
vi.mock('../../../data/index.js', () => ({
  getUserOrderStats: h.getUserOrderStats,
  readRecentOrdersForUser: h.readRecentOrdersForUser,
}))
vi.mock('../../../services/cache/index.js', () => ({
  getCacheService: () => ({ incrementCounter: h.incrementCounter }),
}))

import { getCommissionSummary } from '../commissionSummary.js'

const USER = 'u_4400'

const baseInput = {
  userId: USER,
  limit: 3,
  channel: 'wecom_kf',
  channelUserId: 'wmExternalUser01',
  keyId: 'growth-2026a',
  ip: '127.0.0.1',
}

beforeEach(() => {
  vi.clearAllMocks()
  h.incrementCounter.mockResolvedValue({ count: 1, resetAt: Date.now() + 60000 })
  h.query.mockResolvedValue({ affectedRows: 1 })
})

describe('getCommissionSummary', () => {
  it('非法 userId / limit / channel 直接拒绝，不查库', async () => {
    await expect(getCommissionSummary({ ...baseInput, userId: '../etc/passwd' })).rejects.toMatchObject({
      code: 6006,
    })
    await expect(getCommissionSummary({ ...baseInput, limit: 99 })).rejects.toMatchObject({
      code: 6006,
    })
    await expect(
      getCommissionSummary({ ...baseInput, channel: 'WECOM KF' })
    ).rejects.toMatchObject({ code: 6006 })

    expect(h.incrementCounter).not.toHaveBeenCalled()
    expect(h.queryOne).not.toHaveBeenCalled()
  })

  it('查无此号：返回 6009，并写 not_found 审计', async () => {
    h.queryOne.mockResolvedValue(null)

    await expect(getCommissionSummary(baseInput)).rejects.toMatchObject({ code: 6009 })

    expect(h.query).toHaveBeenCalledTimes(1)
    const [sql, params] = h.query.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('INSERT INTO ai_commission_audits')
    expect(params).toEqual(
      expect.arrayContaining(['growth-2026a', 'wecom_kf', 'wmExternalUser01', USER, 'not_found'])
    )
  })

  it('正常返回汇总 + 近期明细，并写 ok 审计', async () => {
    h.queryOne.mockResolvedValue({ id: USER })
    h.getUserOrderStats.mockResolvedValue({
      total: '5',
      pending: '1',
      approved: '1',
      pendingPayment: '1',
      settled: '2',
      settledAmount: '120.005',
      rejected: '0',
    })
    h.readRecentOrdersForUser.mockResolvedValue([
      {
        id: 'order_1',
        productName: '测试商品A',
        amount: 60,
        status: 'settled',
        createdDate: '2026-12-15',
      },
    ])

    const result = await getCommissionSummary(baseInput)

    expect(result.userId).toBe(USER)
    expect(result.stats).toEqual({
      total: 5,
      pending: 1,
      approved: 1,
      pendingPayment: 1,
      settled: 2,
      settledAmount: 120.01,
      rejected: 0,
    })
    expect(result.recent).toEqual([
      {
        id: 'order_1',
        productName: '测试商品A',
        amount: 60,
        status: 'settled',
        createdDate: '2026-12-15',
      },
    ])
    expect(Object.keys(result.recent[0])).toEqual([
      'id',
      'productName',
      'amount',
      'status',
      'createdDate',
    ])
    expect(h.getUserOrderStats).toHaveBeenCalledWith(USER)
    expect(h.readRecentOrdersForUser).toHaveBeenCalledWith(USER, 3)

    const [sql, params] = h.query.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('INSERT INTO ai_commission_audits')
    expect(params).toEqual(
      expect.arrayContaining(['growth-2026a', 'wecom_kf', 'wmExternalUser01', USER, 'ok', 1, 120.01])
    )
  })

  it('按 keyId 限流命中后不查库', async () => {
    h.incrementCounter.mockResolvedValueOnce({ count: 61, resetAt: Date.now() + 60000 })

    await expect(getCommissionSummary(baseInput)).rejects.toMatchObject({ code: 6008 })

    expect(h.queryOne).not.toHaveBeenCalled()
    expect(h.query).not.toHaveBeenCalled()
  })

  it('按目标用户限流命中后不查库', async () => {
    h.incrementCounter
      .mockResolvedValueOnce({ count: 1, resetAt: Date.now() + 60000 })
      .mockResolvedValueOnce({ count: 31, resetAt: Date.now() + 3600000 })

    await expect(getCommissionSummary(baseInput)).rejects.toMatchObject({ code: 6008 })

    expect(h.queryOne).not.toHaveBeenCalled()
  })

  it('审计写入失败则不返回数据', async () => {
    h.queryOne.mockResolvedValue({ id: USER })
    h.getUserOrderStats.mockResolvedValue({
      total: 1,
      pending: 0,
      approved: 0,
      pendingPayment: 0,
      settled: 1,
      settledAmount: 1,
      rejected: 0,
    })
    h.readRecentOrdersForUser.mockResolvedValue([])
    h.query.mockRejectedValueOnce(new Error('audit down'))

    await expect(getCommissionSummary(baseInput)).rejects.toThrow('audit down')
  })
})
