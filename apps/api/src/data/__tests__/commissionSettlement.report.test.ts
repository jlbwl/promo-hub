import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import { readCommissionSettlementReport } from '../commissionSettlement.js'

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    settleStage: 'prepay',
    amountCents: 0,
    paidCount: '0',
    cancelCount: '0',
    restoreCount: '0',
    reverseCount: '0',
    offsetCount: '0',
    ...overrides,
  }
}

describe('readCommissionSettlementReport 净额报表', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('按状态汇总金额并计算阶段净支付', async () => {
    dbMocks.query
      .mockResolvedValueOnce([
        row({ amountCents: 5970, paidCount: '1' }),
        row({ amountCents: 4200, paidCount: '1', reverseCount: '1' }),
        row({ amountCents: 3000, cancelCount: '2' }),
        row({ amountCents: 1000, cancelCount: '1', restoreCount: '1' }),
        row({ settleStage: 'tail', amountCents: 7000, offsetCount: '1' }),
      ])
      .mockResolvedValueOnce([{ refundCount: '2', refundAmountCents: '5000' }])

    const result = await readCommissionSettlementReport({})

    expect(result.summary).toEqual({
      stage: 'all',
      settlementCount: 5,
      totalAmountCents: 21170,
      paidAmountCents: 5970,
      pendingAmountCents: 1000,
      canceledAmountCents: 3000,
      reversedAmountCents: 4200,
      offsetAmountCents: 7000,
      netPaidAmountCents: -5230,
    })
    expect(result.byStage).toEqual([
      {
        stage: 'prepay',
        settlementCount: 4,
        totalAmountCents: 14170,
        paidAmountCents: 5970,
        pendingAmountCents: 1000,
        canceledAmountCents: 3000,
        reversedAmountCents: 4200,
        offsetAmountCents: 0,
        netPaidAmountCents: 1770,
      },
      {
        stage: 'tail',
        settlementCount: 1,
        totalAmountCents: 7000,
        paidAmountCents: 0,
        pendingAmountCents: 0,
        canceledAmountCents: 0,
        reversedAmountCents: 0,
        offsetAmountCents: 7000,
        netPaidAmountCents: -7000,
      },
    ])
    expect(result.refunds).toEqual({ count: 2, amountCents: 5000 })
  })

  it('冲正优先于已打款、抵扣优先于待打款', async () => {
    dbMocks.query
      .mockResolvedValueOnce([
        row({ amountCents: 100, paidCount: '1', reverseCount: '1', offsetCount: '1' }),
        row({ amountCents: 200, cancelCount: '1', offsetCount: '1' }),
      ])
      .mockResolvedValueOnce([{ refundCount: 0, refundAmountCents: 0 }])

    const result = await readCommissionSettlementReport({})

    expect(result.summary.reversedAmountCents).toBe(100)
    expect(result.summary.offsetAmountCents).toBe(200)
    expect(result.summary.paidAmountCents).toBe(0)
    expect(result.summary.pendingAmountCents).toBe(0)
    expect(result.summary.netPaidAmountCents).toBe(-300)
  })

  it('待打款尾款退款作废只计已作废和退款，不产生负净支付', async () => {
    dbMocks.query
      .mockResolvedValueOnce([
        row({ settleStage: 'tail', amountCents: 7000, cancelCount: '1' }),
      ])
      .mockResolvedValueOnce([{ refundCount: '1', refundAmountCents: '5000' }])

    const result = await readCommissionSettlementReport({})

    expect(result.summary).toMatchObject({
      paidAmountCents: 0,
      pendingAmountCents: 0,
      canceledAmountCents: 7000,
      reversedAmountCents: 0,
      netPaidAmountCents: 0,
    })
    expect(result.refunds).toEqual({ count: 1, amountCents: 5000 })
  })

  it('关键词与日期条件同时作用于流水和退款统计', async () => {
    dbMocks.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ refundCount: 0, refundAmountCents: 0 }])

    await readCommissionSettlementReport({
      keyword: ' 张三 ',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    })

    const [sql, params] = dbMocks.query.mock.calls[0]
    expect(String(sql)).toContain('cs.payeeNameSnapshot LIKE ?')
    expect(String(sql)).toContain('cs.createdAt >= ?')
    expect(String(sql)).toContain('cs.createdAt <= ?')
    expect(params).toEqual([
      '%张三%',
      '%张三%',
      '%张三%',
      '%张三%',
      '2026-11-01 00:00:00',
      '2026-11-30 23:59:59',
    ])

    const refundSql = String(dbMocks.query.mock.calls[1][0])
    expect(refundSql).toContain('FROM order_refunds r')
    expect(refundSql).toContain('cs.orderId = r.orderId')
  })

  it('阶段筛选只返回所选阶段', async () => {
    dbMocks.query
      .mockResolvedValueOnce([row({ settleStage: 'tail', amountCents: 500, paidCount: '1' })])
      .mockResolvedValueOnce([{ refundCount: 0, refundAmountCents: 0 }])

    const result = await readCommissionSettlementReport({ stage: 'tail' })

    expect(result.byStage.map((bucket) => bucket.stage)).toEqual(['tail'])
    expect(result.byStage[0].netPaidAmountCents).toBe(500)
    expect(String(dbMocks.query.mock.calls[0][0])).toContain('cs.settleStage = ?')
  })

  it('无数据时返回零值报表', async () => {
    dbMocks.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ refundCount: null, refundAmountCents: null }])

    const result = await readCommissionSettlementReport({})

    expect(result.summary.settlementCount).toBe(0)
    expect(result.summary.totalAmountCents).toBe(0)
    expect(result.byStage.map((bucket) => bucket.stage)).toEqual(['prepay', 'tail'])
    expect(result.refunds).toEqual({ count: 0, amountCents: 0 })
  })
})
