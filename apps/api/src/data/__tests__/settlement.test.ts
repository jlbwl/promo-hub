import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  applySettlementItemPayment,
  cancelSettlementBatch,
  insertSettlementVoucher,
  listCommissionPaidBatches,
  listCommissionPaidBatchItems,
} from '../settlement.js'

interface FakeConn {
  query: ReturnType<typeof vi.fn>
}

function setupTransaction(conn: FakeConn): void {
  dbMocks.withTransaction.mockImplementation(
    async (fn: (connection: FakeConn) => Promise<unknown>) => fn(conn)
  )
}

const batchRow = {
  id: 'b1',
  status: 'funded',
  managerId: 'm1',
  totalPayableCents: 10000,
}

const itemRow = {
  id: 'i1',
  batchId: 'b1',
  orderId: 'o1',
  status: 'pending',
  active: 1,
  payableAmountCents: 10000,
  paidAmountCents: 6000,
  commissionId: 'c1',
}

describe('settlement data layer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('取消批次时释放明细并把订单回滚到 approved', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[batchRow]])
      .mockResolvedValueOnce([[{ confirmedCount: 0, paidCount: 0 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ itemCount: 1, paidItemCount: 0, confirmedItemCount: 0, unsettledCount: 0 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
    setupTransaction(conn)

    const result = await cancelSettlementBatch('b1', 'a1', '重复批次')

    expect(result).toEqual({ ok: true, releasedOrders: 1 })
    const sqls = conn.query.mock.calls.map((call) => String(call[0]))
    expect(
      sqls.some(
        (sql) =>
          sql.includes("SET status = 'approved'") &&
          sql.includes('payoutBatchId = NULL')
      )
    ).toBe(true)
    expect(
      sqls.some(
        (sql) => sql.includes('active = NULL') && sql.includes("status IN ('pending','failed')")
      )
    ).toBe(true)
  })

  it('存在部分打款（status 仍为 pending 但 paidAmountCents>0）时拒绝取消，不释放订单', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[batchRow]])
      .mockResolvedValueOnce([[{
        confirmedCount: 0,
        paidCount: 0,
        partialPaidCount: 1,
        paidCents: 6000,
        approvedVoucherCount: 0,
      }]])
    setupTransaction(conn)

    const result = await cancelSettlementBatch('b1', 'a1', '重复批次')

    expect(result).toEqual({ ok: false, reason: 'HAS_PARTIAL_PAYMENTS' })
    const sqls = conn.query.mock.calls.map((call) => String(call[0]))
    expect(sqls.some((sql) => sql.includes('payoutBatchId = NULL'))).toBe(false)
    expect(sqls.some((sql) => sql.includes('active = NULL'))).toBe(false)
  })

  it('存在已审核通过的付款凭证时同样拒绝取消（即使金额字段缺失）', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[batchRow]])
      .mockResolvedValueOnce([[{
        confirmedCount: 0,
        paidCount: 0,
        partialPaidCount: 0,
        paidCents: 0,
        approvedVoucherCount: 1,
      }]])
    setupTransaction(conn)

    const result = await cancelSettlementBatch('b1', 'a1', '重复批次')

    expect(result).toEqual({ ok: false, reason: 'HAS_PARTIAL_PAYMENTS' })
    const sqls = conn.query.mock.calls.map((call) => String(call[0]))
    expect(sqls.some((sql) => sql.includes('payoutBatchId = NULL'))).toBe(false)
  })

  it('部分打款按累计值写入，累计不超过应付', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[itemRow]])
      .mockResolvedValueOnce([[batchRow]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ itemCount: 1, paidItemCount: 0, confirmedItemCount: 0, unsettledCount: 1 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ ...itemRow, paidAmountCents: 9000 }]])
    setupTransaction(conn)

    const result = await applySettlementItemPayment({
      itemId: 'i1',
      amountCents: 3000,
      paymentMethod: 'alipay',
      payoutVoucherNo: 'PAY-1',
      paidAt: '2026-11-15 10:00:00',
      paidBy: 'm1',
    })

    expect(result.ok).toBe(true)
    const updateCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('paidAmountCents = paidAmountCents + ?')
    )
    expect(updateCall).toBeTruthy()
    expect(updateCall?.[1]).toContain(3000)
  })

  it('累计超过应付时拒绝写入，不执行 UPDATE', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query.mockResolvedValueOnce([[itemRow]]).mockResolvedValueOnce([[batchRow]])
    setupTransaction(conn)
    dbMocks.queryOne.mockResolvedValue(itemRow)

    const result = await applySettlementItemPayment({
      itemId: 'i1',
      amountCents: 5000,
      paymentMethod: 'alipay',
      payoutVoucherNo: '',
      paidAt: '2026-11-15 10:00:00',
      paidBy: 'm1',
    })

    expect(result).toMatchObject({ ok: false, reason: 'OVERPAY' })
    expect(conn.query).toHaveBeenCalledTimes(2)
    expect(
      conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE settlement_items'))
    ).toBe(false)
  })

  it('凭证去重命中唯一索引时返回 DUPLICATE', async () => {
    const error = Object.assign(
      new Error("Duplicate entry 'x' for key 'uniq_settlement_vouchers_dedupe'"),
      { code: 'ER_DUP_ENTRY' }
    )
    dbMocks.query.mockRejectedValue(error)

    const result = await insertSettlementVoucher({
      id: 'v1',
      scope: 'batch_funding',
      batchId: 'b1',
      itemId: '',
      fileUrl: '/settlement/vouchers/v1/download',
      storageKey: 'a.jpg',
      fileHash: 'hash',
      fileName: 'a.jpg',
      mime: 'image/jpeg',
      size: 100,
      uploadedBy: 'm1',
    })

    expect(result).toEqual({ ok: false, reason: 'DUPLICATE' })
  })

  it('虚拟批次聚合只读 mark_paid 且排除后续冲正/抵扣动作', async () => {
    dbMocks.queryOne.mockResolvedValue({ total: '1' })
    dbMocks.query.mockResolvedValue([
      {
        payDate: '2026-11-22',
        settleStage: 'prepay',
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        itemCount: '3',
        amountCents: '1980',
        paidAt: '2026-11-22 10:00:00',
        operatorNames: '管理员A',
      },
    ])

    const result = await listCommissionPaidBatches({
      managerId: 'm1',
      stage: 'prepay',
      keyword: '金卢比',
      startDate: '2026-11-01',
      endDate: '2026-11-22',
      page: 1,
      pageSize: 20,
    })

    expect(result.total).toBe(1)
    const countSql = String(dbMocks.queryOne.mock.calls[0][0])
    const listSql = String(dbMocks.query.mock.calls[0][0])
    for (const sql of [countSql, listSql]) {
      expect(sql).toContain("op.action = 'mark_paid'")
      expect(sql).toContain("cs.settleStage IN ('prepay', 'tail')")
      expect(sql).toContain('NOT EXISTS')
      expect(sql).toContain('GROUP BY')
      expect(sql).not.toContain('INSERT INTO settlement_batches')
      expect(sql).not.toContain('UPDATE settlement_batches')
    }
    const params = dbMocks.query.mock.calls[0][1] as unknown[]
    expect(params).toEqual(
      expect.arrayContaining(['prepay', 'm1', '2026-11-01 00:00:00', '2026-11-22 00:00:00'])
    )
  })

  it('虚拟批次明细按打款日/类型/经理/团队定位，且不返回未打款流水', async () => {
    dbMocks.query.mockResolvedValue([])

    await listCommissionPaidBatchItems({
      payDate: '2026-11-22',
      settleStage: 'tail',
      managerId: 'm1',
      teamName: '金卢比22',
    })

    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain("op.action = 'mark_paid'")
    expect(sql).toContain('DATE(op.createdAt) = ?')
    expect(sql).toContain("COALESCE(o.managerId, '') = ?")
    expect(sql).toContain("COALESCE(o.teamName, '') = ?")
    expect(sql).toContain('NOT EXISTS')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(['tail', '2026-11-22', 'm1', '金卢比22'])
  })
})
