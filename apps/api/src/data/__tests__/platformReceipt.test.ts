import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  adjustPlatformReceiptAmount,
  computeManagerDueAmount,
  insertPlatformReceipt,
  listPlatformReceipts,
  recalculatePlatformReceiptDue,
  registerPlatformReceiptPayment,
  reviewPlatformReceipt,
} from '../platformReceipt.js'

interface FakeConn {
  query: ReturnType<typeof vi.fn>
}

function setupTransaction(conn: FakeConn): void {
  dbMocks.withTransaction.mockImplementation(
    async (fn: (connection: FakeConn) => Promise<unknown>) => fn(conn)
  )
}

const unregisteredRow = {
  id: 'rcp_1',
  receiptNo: 'SK202611220001',
  managerId: 'm1',
  status: 'unregistered',
  dueAmountCents: 1990,
  systemDueAmountCents: 1990,
  grossAmountCents: 1990,
  refundAmountCents: 0,
  reversalAmountCents: 0,
  offsetAmountCents: 0,
}

describe('platform receipt data layer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('应缴金额按审核通过订单推广费全额冲减已发生退款/冲正/抵扣后计算', async () => {
    dbMocks.queryOne.mockResolvedValue({
      orderCount: '3',
      amountCents: '2440',
      grossAmountCents: '2970',
      refundAmountCents: '400',
      reversalAmountCents: '100',
      offsetAmountCents: '30',
    })

    const result = await computeManagerDueAmount({
      managerId: 'm1',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    })

    expect(result).toEqual({
      amountCents: 2440,
      orderCount: 3,
      grossAmountCents: 2970,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
    })
    const sql = String(dbMocks.queryOne.mock.calls[0][0])
    expect(sql).toContain('FROM orders')
    expect(sql).toContain('deleted = 0')
    expect(sql).toContain("status IN ('approved', 'pending_payment', 'settled')")
    expect(sql).toContain('reviewedAt IS NOT NULL')
    expect(sql).toContain('reviewedAt >= ?')
    expect(sql).toContain('INTERVAL 1 DAY')
    // 冲减取数：退款事实取 order_refunds，冲正取 direction = -1 流水
    expect(sql).toContain('FROM order_refunds')
    expect(sql).toContain('direction = -1')
    // 抵扣与冲正按 offsetOrderId 拆分，同一笔负数流水只计一次
    expect(sql).toContain("SUM(CASE WHEN offsetOrderId = '' THEN ABS(amountCents) ELSE 0 END) AS reversalCents")
    expect(sql).toContain("SUM(CASE WHEN offsetOrderId <> '' THEN ABS(amountCents) ELSE 0 END) AS offsetCents")
    // 同一订单已有退款时不再重复扣冲正
    expect(sql).toContain('CASE WHEN COALESCE(r.refundCents, 0) > 0 THEN 0')
    expect(sql).toContain(
      'GREATEST(t.baseCents - t.refundCents - t.reversalCents - t.offsetCents, 0)'
    )
    expect(sql).not.toContain('INSERT')
    expect(sql).not.toContain('UPDATE')
    expect(dbMocks.queryOne.mock.calls[0][1]).toEqual([
      'm1',
      '2026-11-01 00:00:00',
      '2026-11-30 00:00:00',
    ])
  })

  it('应收列表按经理/状态/周期交集过滤，且只读', async () => {
    dbMocks.queryOne.mockResolvedValue({ total: '1' })
    dbMocks.query.mockResolvedValue([unregisteredRow])

    const result = await listPlatformReceipts({
      managerId: 'm1',
      status: 'unregistered,registered',
      keyword: '金卢比',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      page: 1,
      pageSize: 20,
    })

    expect(result.total).toBe(1)
    const countSql = String(dbMocks.queryOne.mock.calls[0][0])
    const listSql = String(dbMocks.query.mock.calls[0][0])
    for (const sql of [countSql, listSql]) {
      expect(sql).toContain('r.managerId = ?')
      expect(sql).toContain('r.status IN (?, ?)')
      expect(sql).toContain('r.periodEnd >= ?')
      expect(sql).toContain('r.periodStart <= ?')
      expect(sql).not.toContain('INSERT INTO platform_receipts')
      expect(sql).not.toContain('UPDATE platform_receipts')
    }
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['m1', 'unregistered', 'registered', '2026-11-01', '2026-11-30'])
    )
  })

  it('新建应收单在事务内先锁经理行，再查精确周期与交集后插入', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[]]) // SELECT managers ... FOR UPDATE
      .mockResolvedValueOnce([[]]) // 精确周期
      .mockResolvedValueOnce([[]]) // 周期交集
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // INSERT
    setupTransaction(conn)

    const result = await insertPlatformReceipt({
      id: 'rcp_1',
      receiptNo: 'SK202611220001',
      managerId: 'm1',
      managerNameSnapshot: '一队',
      teamName: '金卢比22',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      systemDueAmountCents: 1990,
      grossAmountCents: 2490,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
      orderCount: 2,
      createdBy: 'a1',
      remark: '',
      idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
    })

    expect(result).toEqual({ ok: true })
    expect(dbMocks.withTransaction).toHaveBeenCalledTimes(1)
    const sqls = conn.query.mock.calls.map((call) => String(call[0]))
    expect(sqls[0]).toContain('FROM managers')
    expect(sqls[0]).toContain('FOR UPDATE')
    expect(sqls[1]).toContain('periodStart = ?')
    expect(sqls[1]).toContain('periodEnd = ?')
    expect(sqls[2]).toContain('periodStart <= ?')
    expect(sqls[2]).toContain('periodEnd >= ?')
    // 只锁 managers 行；应收单上的范围查询不加锁，避免不同经理并发时产生间隙锁死锁
    expect(sqls[2]).not.toContain('FOR UPDATE')
    expect(sqls[1]).not.toContain('FOR UPDATE')
    expect(conn.query.mock.calls[1][1]).toEqual(['m1', '2026-11-01', '2026-11-30'])
    expect(conn.query.mock.calls[2][1]).toEqual(['m1', '2026-11-30', '2026-11-01'])
    const insertSql = sqls[3]
    expect(insertSql).toContain('INSERT INTO platform_receipts')
    expect(insertSql).toContain("'unregistered'")
    expect(insertSql).toContain('offsetAmountCents')
    expect(insertSql).not.toContain('settlement_batches')
    expect(insertSql).not.toContain('settlement_items')
  })

  it('事务内查到同经理同周期时返回 DUPLICATE_PERIOD 且不插入', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ id: 'rcp_0' }]])
    setupTransaction(conn)

    const result = await insertPlatformReceipt({
      id: 'rcp_1',
      receiptNo: 'SK202611220001',
      managerId: 'm1',
      managerNameSnapshot: '一队',
      teamName: '金卢比22',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      systemDueAmountCents: 1990,
      grossAmountCents: 2490,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
      orderCount: 2,
      createdBy: 'a1',
      remark: '',
      idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
    })

    expect(result).toEqual({ ok: false, reason: 'DUPLICATE_PERIOD' })
    expect(conn.query.mock.calls.map((call) => String(call[0])).some((sql) => sql.includes('INSERT INTO platform_receipts'))).toBe(false)
  })

  it('事务内查到周期交集时返回 DUPLICATE_OVERLAP 并带回已有周期', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([
        [{ receiptNo: 'SK202611220001', periodStart: '2026-11-15', periodEnd: '2026-12-14' }],
      ])
    setupTransaction(conn)

    const result = await insertPlatformReceipt({
      id: 'rcp_2',
      receiptNo: 'SK202611220002',
      managerId: 'm1',
      managerNameSnapshot: '一队',
      teamName: '金卢比22',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      systemDueAmountCents: 1990,
      grossAmountCents: 2490,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
      orderCount: 2,
      createdBy: 'a1',
      remark: '',
      idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
    })

    expect(result).toEqual({
      ok: false,
      reason: 'DUPLICATE_OVERLAP',
      conflict: { receiptNo: 'SK202611220001', periodStart: '2026-11-15', periodEnd: '2026-12-14' },
    })
    expect(conn.query.mock.calls.map((call) => String(call[0])).some((sql) => sql.includes('INSERT INTO platform_receipts'))).toBe(false)
  })

  it('插入命中唯一键时按索引名映射 DUPLICATE_PERIOD / DUPLICATE_NO / DUPLICATE_IDEMPOTENCY', async () => {
    const cases: Array<[string, string]> = [
      ['uniq_platform_receipts_period', 'DUPLICATE_PERIOD'],
      ['uniq_platform_receipts_no', 'DUPLICATE_NO'],
      ['uniq_platform_receipts_idempotency', 'DUPLICATE_IDEMPOTENCY'],
    ]
    for (const [indexName, reason] of cases) {
      const conn: FakeConn = { query: vi.fn() }
      conn.query
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[]])
        .mockRejectedValueOnce(
          Object.assign(new Error(`Duplicate entry 'm1' for key '${indexName}'`), {
            code: 'ER_DUP_ENTRY',
          })
        )
      setupTransaction(conn)

      const result = await insertPlatformReceipt({
        id: 'rcp_1',
        receiptNo: 'SK202611220001',
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        systemDueAmountCents: 1990,
        grossAmountCents: 2490,
        refundAmountCents: 400,
        reversalAmountCents: 100,
        offsetAmountCents: 30,
        orderCount: 2,
        createdBy: 'a1',
        remark: '',
        idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
      })

      expect(result).toEqual({ ok: false, reason })
    }
  })

  it('已登记/已确认的应收单不允许调整金额，也不写调整留痕', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query.mockResolvedValueOnce([[{ ...unregisteredRow, status: 'registered' }]])
    setupTransaction(conn)

    const result = await adjustPlatformReceiptAmount({
      receiptId: 'rcp_1',
      toAmountCents: 1000,
      adjustmentId: 'pra_1',
      operatorId: 'a1',
      operatorName: '管理员A',
      remark: '少算',
    })

    expect(result).toEqual({ ok: false, reason: 'STATUS_CONFLICT' })
    const sqls = conn.query.mock.calls.map((call) => String(call[0]))
    expect(sqls.some((sql) => sql.includes('UPDATE platform_receipts'))).toBe(false)
    expect(sqls.some((sql) => sql.includes('INSERT INTO platform_receipt_adjustments'))).toBe(false)
    expect(sqls[0]).toContain('FOR UPDATE')
  })

  it('人工调整写入前后值与操作人留痕', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[unregisteredRow]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
    setupTransaction(conn)

    const result = await adjustPlatformReceiptAmount({
      receiptId: 'rcp_1',
      toAmountCents: 1500,
      adjustmentId: 'pra_1',
      operatorId: 'a1',
      operatorName: '管理员A',
      remark: '核对后下调',
    })

    expect(result).toMatchObject({ ok: true, changed: true, fromAmountCents: 1990 })
    const adjustmentCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO platform_receipt_adjustments')
    )
    expect(adjustmentCall?.[1]).toEqual(
      expect.arrayContaining([1990, 1500, 'manual', 'a1', '管理员A', '核对后下调'])
    )
  })

  it('系统重算同步全额/退款/冲正/抵扣四列，应缴变化写调整留痕', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([[unregisteredRow]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
    setupTransaction(conn)

    const result = await recalculatePlatformReceiptDue({
      receiptId: 'rcp_1',
      systemDueAmountCents: 2470,
      grossAmountCents: 2970,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
      orderCount: 3,
      adjustmentId: 'pra_2',
      operatorId: 'a1',
      operatorName: '管理员A',
      remark: '系统重算',
    })

    expect(result).toMatchObject({ ok: true, changed: true, fromAmountCents: 1990, toAmountCents: 2470 })
    const updateCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE platform_receipts')
    )
    expect(String(updateCall?.[0])).toContain('grossAmountCents = ?')
    expect(String(updateCall?.[0])).toContain('refundAmountCents = ?')
    expect(String(updateCall?.[0])).toContain('reversalAmountCents = ?')
    expect(String(updateCall?.[0])).toContain('offsetAmountCents = ?')
    expect(updateCall?.[1]).toEqual([2470, 2970, 400, 100, 30, 2470, 3, 'rcp_1', 'unregistered'])
    const adjustmentCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO platform_receipt_adjustments')
    )
    expect(adjustmentCall?.[1]).toEqual(
      expect.arrayContaining([1990, 2470, 'recalculate', 'a1', '管理员A', '系统重算'])
    )
  })

  it('登记付款只允许 unregistered → registered，禁止覆盖已登记状态', async () => {
    dbMocks.query.mockResolvedValue({ affectedRows: 1 })

    const ok = await registerPlatformReceiptPayment({
      receiptId: 'rcp_1',
      amountCents: 1990,
      paidAccount: '招商银行 6222',
      paidVoucherNo: 'PAY-1',
      voucherId: '',
      operatorId: 'm1',
    })

    expect(ok).toBe(true)
    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain('UPDATE platform_receipts')
    expect(sql).toContain('WHERE id = ? AND status = ?')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['registered', 1990, '招商银行 6222', 'rcp_1', 'unregistered'])
    )
  })

  it('驳回退回未登记并清空登记信息，确认到账只允许 registered → confirmed', async () => {
    dbMocks.query.mockResolvedValue({ affectedRows: 1 })

    const rejected = await reviewPlatformReceipt({
      receiptId: 'rcp_1',
      action: 'reject',
      operatorId: 'a1',
      remark: '流水号对不上',
    })
    expect(rejected).toBe('ok')
    const rejectSql = String(dbMocks.query.mock.calls[0][0])
    expect(rejectSql).toContain('paidAmountCents = NULL')
    expect(rejectSql).toContain('WHERE id = ? AND status = ?')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['unregistered', '流水号对不上', 'rcp_1', 'registered'])
    )

    dbMocks.query.mockClear()
    const approved = await reviewPlatformReceipt({
      receiptId: 'rcp_1',
      action: 'approve',
      operatorId: 'a1',
      remark: '',
    })
    expect(approved).toBe('ok')
    const approveSql = String(dbMocks.query.mock.calls[0][0])
    expect(approveSql).toContain("status = ?")
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['confirmed', 'a1', 'rcp_1', 'registered'])
    )
  })
})
