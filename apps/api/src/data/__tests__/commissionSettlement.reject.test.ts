import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)
vi.mock('../referralSettlement.js', () => ({
  reverseReferralOnOrderRejectedTx: vi.fn().mockResolvedValue(undefined),
  settleReferralForOrderTx: vi.fn().mockResolvedValue(undefined),
}))

import { rejectOrderSettlementTx } from '../commissionSettlement.js'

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

function sqls(conn: FakeConn): string[] {
  return conn.query.mock.calls.map((call) => String(call[0]))
}

const input = {
  orderId: 'o1',
  reason: '资料不合格',
  adminId: 'm1',
  adminName: '经理甲',
  operatorRole: 'manager',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

const orderRow = { id: 'o1', payoutBatchId: null }

const prepayRow = {
  id: 'cs_1',
  orderId: 'o1',
  settleStage: 'prepay',
  amountCents: 5970,
}

const tailRow = {
  id: 'cs_tail',
  orderId: 'o1',
  settleStage: 'tail',
  amountCents: 13930,
}

const taskRow = {
  id: 'prt_1',
  orderId: 'o1',
  settlementId: 'cs_1',
  amountCents: 5970,
  status: 'pending',
  reason: '资料不合格',
  source: 'review_reject',
  refundId: '',
  refundNo: '',
  handledBy: '',
  handledAt: null,
  createdBy: 'm1',
  createdAt: '2026-11-21 10:00:00',
}

const writeResult = { affectedRows: 1 }

describe('rejectOrderSettlementTx 审核驳回结算', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('预付已打款：生成一条预付款应退款任务', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[]],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [[]],
      [writeResult],
      [[taskRow]],
    ])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toMatchObject({
      ok: true,
      refundAmountCents: 5970,
      canceledTail: false,
      canceledPrepay: false,
      refundTask: { id: 'prt_1', amountCents: 5970, status: 'pending' },
    })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO prepay_refund_tasks'))).toBe(true)
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO commission_settlement_operations'))).toBe(false)
  })

  it('预付待打款：作废预付，不生成退款任务', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[]],
      [[prepayRow]],
      [[]],
      [writeResult],
    ])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toMatchObject({
      ok: true,
      refundAmountCents: 0,
      canceledPrepay: true,
      refundTask: null,
    })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO prepay_refund_tasks'))).toBe(false)
  })

  it('尾款待打款时作废尾款，预付已打款仍生成退款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[tailRow]],
      [[]],
      [writeResult],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [[]],
      [writeResult],
      [[taskRow]],
    ])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toMatchObject({
      ok: true,
      canceledTail: true,
      refundAmountCents: 5970,
    })
    const cancelCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations') &&
      (call[1] as unknown[]).includes('cancel')
    )
    expect(cancelCall).toBeTruthy()
  })

  it('尾款也已打款：金额并入应退款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[tailRow]],
      [[{ settlementId: tailRow.id, action: 'mark_paid' }]],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [[]],
      [writeResult],
      [[{ ...taskRow, amountCents: 19900 }]],
    ])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toMatchObject({ ok: true, refundAmountCents: 19900 })
    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO prepay_refund_tasks')
    )
    expect(insertCall?.[1]).toContain(19900)
  })

  it('重复驳回直接回读已有任务，不重复插入', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[]],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [[taskRow]],
    ])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toMatchObject({ ok: true, refundTask: { id: 'prt_1' } })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO prepay_refund_tasks'))).toBe(false)
  })

  it('旧批次订单不进入退款任务', async () => {
    const conn = setupConn([[[{ ...orderRow, payoutBatchId: 'b1' }]]])

    const result = await rejectOrderSettlementTx(conn, input)

    expect(result).toEqual({ ok: false, reason: 'ORDER_IN_LEGACY_BATCH' })
    expect(conn.query).toHaveBeenCalledTimes(1)
  })
})
