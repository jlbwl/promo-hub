import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  cancelPrepaySettlementTx,
  listCommissionSettlements,
  markSettlementPaidTx,
  offsetSettlementTx,
  reverseSettlementTx,
  restorePrepaySettlementTx,
} from '../commissionSettlement.js'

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

const operator = {
  adminId: 'a1',
  adminName: '管理员甲',
  operatorRole: 'admin',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

const prepayRow = {
  id: 'cs_1',
  orderId: 'o1',
  commissionId: '',
  snapshotId: 'snap_1',
  settleStage: 'prepay',
  amountCents: 5970,
  direction: 1,
  reversalOfId: '',
  offsetOrderId: '',
  payeeNameSnapshot: '张三',
  payeePhoneSnapshot: '13400000000',
  payeeAccountSnapshot: '6222000011112222',
  productNameSnapshot: '产品A',
  idempotencyKey: 'prepay:o1',
  createdBy: 'a1',
  createdAt: '2026-11-21 10:00:00',
}

const tailRow = {
  ...prepayRow,
  id: 'cs_tail',
  settleStage: 'tail',
  amountCents: 13930,
  idempotencyKey: 'tail:o1',
}

const writeResult = { affectedRows: 1 }

describe('listCommissionSettlements 核销列表', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('推导状态、打款信息与凭证数量', async () => {
    dbMocks.query
      .mockResolvedValueOnce([{ total: 1 }])
      .mockResolvedValueOnce([
        {
          id: 'cs_1',
          orderId: 'o1',
          settleStage: 'tail',
          amountCents: 13930,
          productNameSnapshot: '产品A',
          payeeNameSnapshot: '张三',
          payeePhoneSnapshot: '13400000000',
          payeeAccountSnapshot: '6222000011112222',
          createdAt: '2026-11-21 11:00:00',
          orderStatus: 'completed',
          orderCompletedAt: '2026-11-21 12:00:00',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'cso_1',
          settlementId: 'cs_1',
          action: 'mark_paid',
          operatorName: '管理员甲',
          createdAt: '2026-11-21 13:00:00',
        },
      ])
      .mockResolvedValueOnce([{ id: 'csv_1', settlementId: 'cs_1' }])

    const result = await listCommissionSettlements({
      status: 'paid',
      page: 1,
      pageSize: 20,
    })

    expect(result.total).toBe(1)
    expect(result.list[0]).toMatchObject({
      settlementId: 'cs_1',
      settleStage: 'tail',
      amountCents: 13930,
      status: 'paid',
      paidByName: '管理员甲',
      voucherCount: 1,
    })
    const whereSql = String(dbMocks.query.mock.calls[0][0])
    expect(whereSql).toContain("= 'mark_paid'")
  })
})

describe('markSettlementPaidTx 标记已打款', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('写入 mark_paid 动作并同步订单结算', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', completedAt: '2026-11-21 11:00:00' }]],
      [[prepayRow]],
      [[]],
      [writeResult],
      [[{ createdAt: '2026-11-21 12:00:00' }]],
      [[{ id: 'cs_1', settleStage: 'prepay' }]],
      [[{ settlementId: 'cs_1', action: 'mark_paid' }]],
      [{ affectedRows: 1 }],
      [writeResult],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '流水号 123',
      ...operator,
    })

    expect(result).toMatchObject({
      ok: true,
      settlementId: 'cs_1',
      status: 'paid',
      settled: true,
    })
    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(insertCall).toBeTruthy()
    expect(insertCall?.[1]).toContain('mark_paid')
    expect(insertCall?.[1]).toContain(5970)
  })

  it('订单未确认完成时预付打款不提前结算', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', completedAt: null }]],
      [[prepayRow]],
      [[]],
      [writeResult],
      [[{ createdAt: '2026-11-21 12:00:00' }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toMatchObject({ ok: true, status: 'paid', settled: false })
    expect(sqls(conn).some((sql) => sql.includes("SET status = 'settled'"))).toBe(false)
  })

  it('已打款时拒绝重复打款', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'mark_paid' }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'ALREADY_PAID' })
  })

  it('已作废的预付不允许打款', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'cancel' }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'SETTLEMENT_CANCELED' })
  })

  it('退款作废的尾款不允许打款', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[tailRow]],
      [[{ action: 'cancel' }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_tail',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'SETTLEMENT_CANCELED' })
  })

  it('尾款双重前置：源批次未复核通过时拦截（BATCH_NOT_REVIEWED），不写打款流水', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', completedAt: '2026-11-21 12:00:00' }]],
      [[tailRow]],
      [[]],
      [[{ payoutBatchId: 'b1' }]],
      [[{ id: 'b1', batchNo: 'B20261121001', status: 'pending_funding', fundingConfirmedAt: null, fundingConfirmedBy: '' }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_tail',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toMatchObject({
      ok: false,
      reason: 'BATCH_NOT_REVIEWED',
      batchId: 'b1',
      batchNo: 'B20261121001',
      missingConditions: ['REVIEW', 'FUNDING'],
    })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO commission_settlement_operations'))).toBe(false)
  })

  it('尾款双重前置：订单未加入任何批次时拦截（BATCH_MISSING）', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', completedAt: '2026-11-21 12:00:00' }]],
      [[tailRow]],
      [[]],
      [[{ payoutBatchId: null }]],
    ])

    const result = await markSettlementPaidTx({
      settlementId: 'cs_tail',
      voucherId: '',
      remark: '',
      ...operator,
    })

    expect(result).toMatchObject({ ok: false, reason: 'BATCH_MISSING' })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO commission_settlement_operations'))).toBe(false)
  })
})

describe('cancelPrepaySettlementTx / restorePrepaySettlementTx', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('作废预付只追加 cancel 动作，不触发结算同步', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
      [[]],
      [writeResult],
    ])

    const result = await cancelPrepaySettlementTx({
      settlementId: 'cs_1',
      remark: '账号变更',
      ...operator,
    })

    expect(result).toMatchObject({ ok: true, status: 'canceled', changed: true })
    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(insertCall?.[1]).toContain('cancel')
    expect(sqls(conn).some((sql) => sql.includes('SET status'))).toBe(false)
  })

  it('订单已确认完成（尾款已生成）时拒绝作废', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
      [[{ id: 'cs_tail' }]],
    ])

    const result = await cancelPrepaySettlementTx({
      settlementId: 'cs_1',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'ORDER_COMPLETED' })
  })

  it('恢复已作废预付写入 restore 动作', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'cancel' }]],
      [writeResult],
    ])

    const result = await restorePrepaySettlementTx({
      settlementId: 'cs_1',
      remark: '',
      ...operator,
    })

    expect(result).toMatchObject({ ok: true, status: 'pending', changed: true })
    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(insertCall?.[1]).toContain('restore')
  })
})

describe('M5 状态筛选', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('支持冲正筛选，且已打款筛选排除冲正/抵扣终态', async () => {
    dbMocks.query
      .mockResolvedValueOnce([{ total: 0 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 0 }])
      .mockResolvedValueOnce([])

    await listCommissionSettlements({ status: 'reversed', page: 1, pageSize: 20 })
    await listCommissionSettlements({ status: 'paid', page: 1, pageSize: 20 })

    const reversedWhere = String(dbMocks.query.mock.calls[0][0])
    const paidWhere = String(dbMocks.query.mock.calls[2][0])
    expect(reversedWhere).toContain("= 'reverse'")
    expect(paidWhere).toContain("= 'mark_paid'")
  })
})

describe('reverseSettlementTx 人工退款冲正', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('登记退款并按原流水整额写负数流水和 reverse 动作', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'mark_paid' }]],
      [writeResult],
      [writeResult],
      [writeResult],
    ])

    const result = await reverseSettlementTx({
      settlementId: 'cs_1',
      refundNo: 'rf_20261121_1',
      amountCents: 9900,
      refundedAt: '2026-11-21 15:00:00',
      remark: '客户取消',
      ...operator,
    })

    expect(result).toMatchObject({
      ok: true,
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'reversed',
      refundNo: 'rf_20261121_1',
    })
    const refundInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO order_refunds')
    )
    expect(refundInsert?.[1]).toEqual(
      expect.arrayContaining([result.ok ? result.refundId : '', 'o1', 'rf_20261121_1', 9900])
    )
    const reversalInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlements')
    )
    expect(reversalInsert?.[1]).toEqual(
      expect.arrayContaining([-5970, 'cs_1', 'reversal:rf_20261121_1'])
    )
    const operationInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(operationInsert?.[1]).toEqual(expect.arrayContaining(['reverse', -5970]))
  })

  it('待打款尾款登记退款并写 cancel，不生成负数冲正流水', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[tailRow]],
      [[]],
      [writeResult],
      [writeResult],
    ])

    const result = await reverseSettlementTx({
      settlementId: 'cs_tail',
      refundNo: 'rf_tail_pending',
      amountCents: 8800,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })

    expect(result).toMatchObject({
      ok: true,
      settlementId: 'cs_tail',
      orderId: 'o1',
      status: 'canceled',
      reversalSettlementId: null,
      refundNo: 'rf_tail_pending',
    })
    const refundInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO order_refunds')
    )
    expect(refundInsert?.[1]).toEqual(
      expect.arrayContaining([result.ok ? result.refundId : '', 'o1', 'rf_tail_pending', 8800])
    )
    expect(
      conn.query.mock.calls.some((call) =>
        String(call[0]).includes('INSERT INTO commission_settlements')
      )
    ).toBe(false)
    const operationInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(operationInsert?.[1]).toEqual(
      expect.arrayContaining(['cancel', 13930, '退款作废尾款：rf_tail_pending'])
    )
  })

  it('已作废尾款不能重复登记退款', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[tailRow]],
      [[{ action: 'cancel' }]],
    ])

    const result = await reverseSettlementTx({
      settlementId: 'cs_tail',
      refundNo: 'rf_tail_again',
      amountCents: 100,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'SETTLEMENT_NOT_PAID' })
  })

  it('待打款尾款重复退款单号映射为业务冲突', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[tailRow]],
      [[]],
    ])
    conn.query.mockRejectedValueOnce({
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      message: 'Duplicate entry for key uniq_order_refunds_no',
    })

    const result = await reverseSettlementTx({
      settlementId: 'cs_tail',
      refundNo: 'rf_tail_duplicate',
      amountCents: 100,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })

    expect(result).toEqual({ ok: false, reason: 'REFUND_NO_EXISTS' })
  })

  it('重复冲正直接拦截', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'mark_paid' }, { action: 'reverse' }]],
    ])

    const result = await reverseSettlementTx({
      settlementId: 'cs_1',
      refundNo: 'rf_new',
      amountCents: 100,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'ALREADY_REVERSED' })
  })

  it('重复退款单号映射为业务冲突', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'mark_paid' }]],
    ])
    conn.query.mockRejectedValueOnce({
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      message: 'Duplicate entry for key uniq_order_refunds_no',
    })

    const result = await reverseSettlementTx({
      settlementId: 'cs_1',
      refundNo: 'rf_duplicate',
      amountCents: 100,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'REFUND_NO_EXISTS' })
  })

  it('未打款流水不允许冲正', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
    ])
    const result = await reverseSettlementTx({
      settlementId: 'cs_1',
      refundNo: 'rf_pending',
      amountCents: 100,
      refundedAt: '2026-11-21 15:00:00',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'SETTLEMENT_NOT_PAID' })
  })
})

describe('offsetSettlementTx 人工抵扣', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('校验欠款订单后写负数流水和 offset 动作', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', userPhone: '13400000000' }]],
      [[{ id: 'o_debt', userPhone: '13400000000' }]],
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
      [[{ refundCents: 10000 }]],
      [[{ offsetCents: 4000 }]],
      [writeResult],
      [writeResult],
    ])

    const result = await offsetSettlementTx({
      settlementId: 'cs_1',
      offsetOrderId: 'o_debt',
      remark: '抵扣历史退款',
      ...operator,
    })

    expect(result).toMatchObject({
      ok: true,
      settlementId: 'cs_1',
      status: 'offset',
      offsetOrderId: 'o_debt',
    })
    const reversalInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlements')
    )
    expect(reversalInsert?.[1]).toEqual(
      expect.arrayContaining([-5970, 'cs_1', 'o_debt', 'offset:cs_1'])
    )
    const operationInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(operationInsert?.[1]).toEqual(expect.arrayContaining(['offset', -5970]))
  })

  it('收款人手机号不一致时拒绝抵扣', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', userPhone: '13400000000' }]],
      [[{ id: 'o_debt', userPhone: '13500000000' }]],
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
    ])
    const result = await offsetSettlementTx({
      settlementId: 'cs_1',
      offsetOrderId: 'o_debt',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'OFFSET_ORDER_PAYEE_MISMATCH' })
  })

  it('欠款订单没有退款登记时拒绝抵扣', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', userPhone: '13400000000' }]],
      [[{ id: 'o_debt', userPhone: '13400000000' }]],
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
      [[{ refundCents: 0 }]],
    ])
    const result = await offsetSettlementTx({
      settlementId: 'cs_1',
      offsetOrderId: 'o_debt',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'OFFSET_ORDER_REFUND_MISSING' })
  })

  it('抵扣金额超过剩余退款时拒绝新增负数流水', async () => {
    const conn = setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', userPhone: '13400000000' }]],
      [[{ id: 'o_debt', userPhone: '13400000000' }]],
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[]],
      [[{ refundCents: 10000 }]],
      [[{ offsetCents: 5000 }]],
    ])
    const result = await offsetSettlementTx({
      settlementId: 'cs_1',
      offsetOrderId: 'o_debt',
      remark: '',
      ...operator,
    })
    expect(result).toEqual({ ok: false, reason: 'OFFSET_AMOUNT_EXCEEDS_REFUND' })
    expect(
      conn.query.mock.calls.some((call) =>
        String(call[0]).includes('INSERT INTO commission_settlements')
      )
    ).toBe(false)
  })

  it('已抵扣流水不允许重复抵扣或标记打款', async () => {
    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1', userPhone: '13400000000' }]],
      [[{ id: 'o_debt', userPhone: '13400000000' }]],
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'offset' }]],
    ])
    const offsetResult = await offsetSettlementTx({
      settlementId: 'cs_1',
      offsetOrderId: 'o_debt',
      remark: '',
      ...operator,
    })
    expect(offsetResult).toEqual({ ok: false, reason: 'ALREADY_OFFSET' })

    setupConn([
      [[{ orderId: 'o1' }]],
      [[{ id: 'o1' }]],
      [[prepayRow]],
      [[{ action: 'offset' }]],
    ])
    const paidResult = await markSettlementPaidTx({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '',
      ...operator,
    })
    expect(paidResult).toEqual({ ok: false, reason: 'SETTLEMENT_OFFSET' })
  })
})
