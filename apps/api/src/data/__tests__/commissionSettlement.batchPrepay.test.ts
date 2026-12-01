import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import { batchMarkPrepayPaidTx } from '../commissionSettlement.js'

interface FakeConn {
  query: ReturnType<typeof vi.fn>
}

function setupConn(responses: unknown[]): FakeConn {
  const queue = [...responses]
  const conn: FakeConn = {
    query: vi.fn(async (sql: unknown) => {
      // paidAt 为结算单状态的派生列，由实现内部维护，测试队列无需感知
      if (String(sql).includes('commission_settlements SET paidAt')) {
        return [{ affectedRows: 1 }]
      }
      return queue.length > 0 ? queue.shift() : [[]]
    }),
  }
  dbMocks.withTransaction.mockImplementation(
    async (fn: (connection: FakeConn) => Promise<unknown>) => fn(conn)
  )
  return conn
}

const operator = {
  adminId: 'a1',
  adminName: '管理员甲',
  operatorRole: 'admin',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

const input = {
  date: '2026-11-22',
  teamName: '团队A',
  managerId: '',
  remark: '每日收单批量打款：2026-11-22 团队A',
  ...operator,
}

const writeResult = { affectedRows: 1 }

describe('batchMarkPrepayPaidTx 团队批量预付打款', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('逐笔复用单条打款规则：待打款入账，已打款跳过', async () => {
    const conn = setupConn([
      // 候选预付流水（同一团队两笔）
      [
        [
          { settlementId: 'cs_1', orderId: 'o1', amountCents: 5970, orderCompletedAt: null },
          { settlementId: 'cs_2', orderId: 'o2', amountCents: 3000, orderCompletedAt: null },
        ],
      ],
      // 既有的核销动作：cs_2 已打款
      [[{ settlementId: 'cs_2', action: 'mark_paid' }]],
      // cs_1 写入 mark_paid
      [writeResult],
      [[{ createdAt: '2026-11-22 10:00:00' }]],
    ])

    const result = await batchMarkPrepayPaidTx(input)

    expect(result).toMatchObject({
      date: '2026-11-22',
      teamName: '团队A',
      paidCount: 1,
      paidAmountCents: 5970,
    })
    expect(result.paid).toHaveLength(1)
    expect(result.paid[0]).toMatchObject({
      settlementId: 'cs_1',
      orderId: 'o1',
      amountCents: 5970,
    })
    // paidAt 为读路径传输口径：ISO 瞬时字符串（前端统一按北京时间展示）
    expect(result.paid[0]?.paidAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(result.skipped).toEqual([
      { settlementId: 'cs_2', orderId: 'o2', reason: 'ALREADY_PAID' },
    ])

    const insertCalls = conn.query.mock.calls.filter((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(insertCalls).toHaveLength(1)
    expect(insertCalls[0]?.[1]).toContain('mark_paid')
    expect(insertCalls[0]?.[1]).toContain(5970)

    const candidateSql = String(conn.query.mock.calls[0]?.[0])
    expect(candidateSql).toContain("s.settleStage = 'prepay'")
    expect(candidateSql).toContain('daily_order_receipts')
    expect(candidateSql).toContain('FOR UPDATE')
  })

  it('重复执行不产生第二笔打款记录', async () => {
    const conn = setupConn([
      [
        [
          { settlementId: 'cs_1', orderId: 'o1', amountCents: 5970, orderCompletedAt: null },
          { settlementId: 'cs_2', orderId: 'o2', amountCents: 3000, orderCompletedAt: null },
        ],
      ],
      [
        [
          { settlementId: 'cs_1', action: 'mark_paid' },
          { settlementId: 'cs_2', action: 'mark_paid' },
        ],
      ],
    ])

    const result = await batchMarkPrepayPaidTx(input)

    expect(result).toMatchObject({ paidCount: 0, paidAmountCents: 0 })
    expect(result.skipped.map((item) => item.reason)).toEqual(['ALREADY_PAID', 'ALREADY_PAID'])
    expect(
      conn.query.mock.calls.some((call) =>
        String(call[0]).includes('INSERT INTO commission_settlement_operations')
      )
    ).toBe(false)
  })

  it('未传 managerId 时按整个团队跨渠道取数', async () => {
    const conn = setupConn([[[]]])

    await batchMarkPrepayPaidTx({ ...input, managerId: '' })

    const candidateCall = conn.query.mock.calls[0]
    expect(String(candidateCall?.[0])).not.toContain('o.managerId = ?')
    expect(candidateCall?.[1]).toEqual(['2026-11-22 00:00:00', '2026-11-22 00:00:00', '团队A'])
  })

  it('传入 managerId 时限定渠道经理并将团队名归一化后匹配', async () => {
    const conn = setupConn([[[]]])

    await batchMarkPrepayPaidTx({ ...input, managerId: 'm_1' })

    const candidateCall = conn.query.mock.calls[0]
    expect(String(candidateCall?.[0])).toContain('o.managerId = ?')
    expect(candidateCall?.[1]).toEqual([
      '2026-11-22 00:00:00',
      '2026-11-22 00:00:00',
      '团队A',
      'm_1',
    ])
  })

  it('候选为空时直接返回，不写任何动作', async () => {
    const conn = setupConn([[[]]])

    const result = await batchMarkPrepayPaidTx(input)

    expect(result).toEqual({
      date: '2026-11-22',
      teamName: '团队A',
      managerId: '',
      paidCount: 0,
      paidAmountCents: 0,
      paid: [],
      skipped: [],
    })
    expect(conn.query).toHaveBeenCalledTimes(1)
  })

  it('非预期失败向上抛出，由事务整体回滚', async () => {
    const conn = setupConn([
      [[{ settlementId: 'cs_1', orderId: 'o1', amountCents: 5970 }]],
      [[]],
    ])
    conn.query.mockRejectedValueOnce(new Error('DB write failed'))

    await expect(batchMarkPrepayPaidTx(input)).rejects.toThrow('DB write failed')
  })
})
