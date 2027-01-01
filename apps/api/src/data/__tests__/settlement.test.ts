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
  confirmSettlementItem,
  createSettlementBatchTx,
  insertSettlementVoucher,
  listCommissionPaidBatches,
  listCommissionPaidBatchItems,
  reviewSettlementFunding,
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

function makeCreateInput(): Parameters<typeof createSettlementBatchTx>[0] {
  return {
    id: 'b1',
    managerId: 'm1',
    managerNameSnapshot: '一队',
    settleMode: 'manager_only',
    totalPayableCents: 0,
    itemCount: 1,
    idempotencyKey: 'k1',
    requestHash: 'h1',
    createdBy: 'm1',
    remark: '',
    items: [
      {
        id: 'i1',
        orderId: 'o1',
        commissionId: '',
        userId: 'u1',
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '',
        payeeAccountSnapshot: '',
        productNameSnapshot: '产品A',
        grossAmountCents: 0,
        feeCents: 0,
        payableAmountCents: 0,
      },
    ],
  }
}

/** 按建批事务的查询顺序铺好 mock：发号 4 条 → 批次 INSERT → 锁订单 → 更新订单 → 明细 INSERT */
function mockSuccessfulBatchTx(conn: FakeConn): void {
  conn.query
    .mockResolvedValueOnce([[{ maxSeq: 0 }]])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[{ lastSeq: 0 }]])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[]])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([{ affectedRows: 1 }])
}

describe('settlement data layer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('全部 0 元的经理结算批次创建即落 no_payment，明细标记 zero_due', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockSuccessfulBatchTx(conn)
    setupTransaction(conn)

    const result = await createSettlementBatchTx(makeCreateInput())

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('批次创建失败')
    expect(result.batchNo).toMatch(/^ST\d{14}$/)
    const batchInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO settlement_batches')
    )
    expect(batchInsert?.[1]).toEqual(expect.arrayContaining(['no_payment', 'manager_only']))
    const itemInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO settlement_items')
    )
    expect(itemInsert?.[1]).toEqual(expect.arrayContaining(['zero_due']))
  })

  it('建批遇到死锁时自动重试一次，第二次成功', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockSuccessfulBatchTx(conn)
    let attempts = 0
    dbMocks.withTransaction.mockImplementation(
      async (fn: (connection: FakeConn) => Promise<unknown>) => {
        attempts += 1
        if (attempts === 1) {
          throw Object.assign(new Error('Deadlock found when trying to get lock'), {
            code: 'ER_LOCK_DEADLOCK',
            errno: 1213,
          })
        }
        return fn(conn)
      }
    )

    const result = await createSettlementBatchTx(makeCreateInput())

    expect(attempts).toBe(2)
    expect(result.ok).toBe(true)
  })

  it('连续两次死锁时返回可映射 409 的结果，不抛 500', async () => {
    dbMocks.withTransaction.mockRejectedValue(
      Object.assign(new Error('Deadlock found when trying to get lock'), {
        code: 'ER_LOCK_DEADLOCK',
        errno: 1213,
      })
    )

    const result = await createSettlementBatchTx(makeCreateInput())

    expect(result).toEqual({ ok: false, reason: 'BATCH_RETRY_EXHAUSTED' })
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
    // 双写：元镜像按累计后的分值换算
    expect(String(updateCall?.[0])).toContain('paidAmount = (COALESCE(paidAmountCents, 0) + ?) / 100')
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
    expect(sql).toContain('DATE(cs.paidAt) = ?')
    expect(sql).toContain("COALESCE(o.managerId, '') = ?")
    expect(sql).toContain("COALESCE(o.teamName, '') = ?")
    expect(sql).toContain('NOT EXISTS')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(['tail', '2026-11-22', 'm1', '金卢比22'])
  })

  it('撤销批次只释放本批次订单，并失效明细但不删除；废弃的 receivedAt 不参与判定', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 'b1',
            status: 'pending_funding',
            receivedAt: '2026-11-23 10:00:00',
            fundingRegisteredAt: null,
            fundingAmountCents: null,
          },
        ],
      ])
      .mockResolvedValueOnce([[{ status: 'included', paidAmountCents: 0 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
    setupTransaction(conn)

    const result = await cancelSettlementBatch('b1', { operatorId: 'm1', reason: '重复建批' })

    expect(result).toBe('ok')
    const releaseOrders = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('SET payoutBatchId = NULL')
    )
    expect(releaseOrders?.[1]).toEqual(['b1'])
    const cancelItems = conn.query.mock.calls.find((call) =>
      String(call[0]).includes("status = 'canceled', active = NULL")
    )
    expect(cancelItems?.[0]).toContain('UPDATE settlement_items')
    expect(String(cancelItems?.[0])).not.toContain('DELETE')
    expect(cancelItems?.[1]).toEqual(['重复建批', 'b1'])
  })

  it('撤销遇到团队结算引用时直接阻断，不释放订单也不改明细', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 'b1',
            status: 'pending_funding',
            receivedAt: null,
            fundingRegisteredAt: null,
            fundingAmountCents: null,
          },
        ],
      ])
      .mockResolvedValueOnce([[{ status: 'included', paidAmountCents: 0 }]])
      .mockResolvedValueOnce([[{ orderId: 'o1' }]])
    setupTransaction(conn)

    const result = await cancelSettlementBatch('b1', { operatorId: 'm1', reason: '' })

    expect(result).toBe('HAS_TEAM_SETTLEMENT')
    expect(
      conn.query.mock.calls.some(
        (call) =>
          String(call[0]).includes('SET payoutBatchId = NULL') ||
          String(call[0]).includes('UPDATE settlement_items')
      )
    ).toBe(false)
  })

  it('已登记付款时事务内拒绝撤销', async () => {
    const conn: FakeConn = { query: vi.fn() }
    conn.query.mockResolvedValueOnce([
      [
        {
          id: 'b1',
          status: 'pending_funding',
          receivedAt: null,
          fundingRegisteredAt: '2026-11-23 09:00:00',
          fundingAmountCents: 9950,
        },
      ],
    ])
    setupTransaction(conn)

    await expect(
      cancelSettlementBatch('b1', { operatorId: 'm1', reason: '' })
    ).resolves.toBe('FUNDING_REGISTERED')
    expect(conn.query).toHaveBeenCalledTimes(1)
  })
})

/**
 * 发放推进口径：不依赖订单停在 pending_payment，而是看订单实际状态与批次归属。
 * 覆盖两条路径：逐笔「确认到账」会推进订单/佣金；经理批次「复核通过」只完成
 * 交款确认，不得推进订单/佣金，以及异常状态下不误改订单。
 */
describe('结算完成后订单与佣金推进', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const paidItem = {
    id: 'i1',
    batchId: 'b1',
    orderId: 'o1',
    status: 'paid',
    active: 1,
    payableAmountCents: 10000,
    paidAmountCents: 10000,
    commissionId: 'c1',
    orderIdSnapshot: 'o1',
  }

  /** 按 SQL 语义回包：订单推进、佣金回写、批次计数、回读明细 */
  function mockConfirmTx(conn: FakeConn, orderAffectedRows: number): void {
    conn.query.mockImplementation(async (sql: string) => {
      const text = String(sql)
      if (text.includes('FROM settlement_items WHERE id = ? FOR UPDATE')) return [[paidItem]]
      if (text.includes('UPDATE settlement_items')) return [{ affectedRows: 1 }]
      if (text.includes('UPDATE orders')) return [{ affectedRows: orderAffectedRows }]
      if (text.includes('UPDATE commissions')) return [{ affectedRows: 1 }]
      if (text.includes('FROM settlement_items WHERE batchId = ?')) {
        return [[{ itemCount: 1, paidItemCount: 1, confirmedItemCount: 1, unsettledCount: 0 }]]
      }
      if (text.includes('UPDATE settlement_batches')) return [{ affectedRows: 1 }]
      return [[{ ...paidItem, status: 'confirmed' }]]
    })
    setupTransaction(conn)
  }

  it('订单为 approved（建批不改状态）时确认到账即将订单置为已发放', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockConfirmTx(conn, 1)

    const result = await confirmSettlementItem('i1', 'a1')

    expect(result.ok).toBe(true)
    const orderUpdate = conn.query.mock.calls.find((call) => String(call[0]).includes('UPDATE orders'))
    const sql = String(orderUpdate?.[0])
    // 口径：按实际状态推进，不再要求 pending_payment
    expect(sql).toContain("status IN ('approved', 'pending_payment', 'settled')")
    expect(sql).toContain('deleted = 0')
    expect(sql).toContain('payoutBatchId = ?')
    // 已结算订单幂等，发放时间不被覆盖
    expect(sql).toContain('settledAt = COALESCE(settledAt, ?)')
    expect(orderUpdate?.[1]).toEqual([expect.any(String), 'o1', 'b1'])
  })

  it('订单已结算时确认到账幂等通过，并补齐佣金发放', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockConfirmTx(conn, 1)

    const result = await confirmSettlementItem('i1', 'a1')

    expect(result.ok).toBe(true)
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE commissions'))).toBe(true)
  })

  it('订单已驳回/已删除/不在本批次时拒绝推进，且不写佣金', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockConfirmTx(conn, 0)

    const result = await confirmSettlementItem('i1', 'a1')

    expect(result).toMatchObject({ ok: false, reason: 'ORDER_STATE_CONFLICT' })
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE commissions'))).toBe(false)
  })

  function mockReviewTx(conn: FakeConn, settleMode: 'manager_only' | 'legacy_team_payout'): void {
    conn.query.mockImplementation(async (sql: string) => {
      const text = String(sql)
      if (text.includes('FROM settlement_batches WHERE id = ? FOR UPDATE')) {
        return [[{ id: 'b1', status: 'funded_pending_review', settleMode }]]
      }
      if (text.includes('UPDATE orders')) return [{ affectedRows: 2 }]
      if (text.includes('UPDATE commissions')) return [{ affectedRows: 2 }]
      return [{ affectedRows: 1 }]
    })
    setupTransaction(conn)
  }

  it('经理批次复核通过只完成交款确认：批次 completed，不推进订单与佣金', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockReviewTx(conn, 'manager_only')

    await expect(reviewSettlementFunding('b1', 'approve', 'a1', '')).resolves.toBe('ok')

    const batchUpdate = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('SET status = ?, fundingConfirmedBy')
    )
    expect(batchUpdate?.[1]).toEqual(expect.arrayContaining(['completed']))

    // completed 只表示「经理向平台交款已复核」，不表示推广者佣金已打款：
    // 复核动作不得顺手把订单置为已发放、把佣金置为已发放（真实打款走团队尾款流程）。
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE orders'))).toBe(false)
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE commissions'))).toBe(
      false
    )

    // 批次级凭证复核状态照常写入
    const voucherUpdate = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('UPDATE settlement_vouchers')
    )
    expect(voucherUpdate?.[1]).toEqual(['approved', 'a1', expect.any(String), '', 'b1'])
  })

  it('历史团队批次复核通过只置 funded，不推进订单与佣金（仍走逐笔确认）', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockReviewTx(conn, 'legacy_team_payout')

    await expect(reviewSettlementFunding('b1', 'approve', 'a1', '')).resolves.toBe('ok')

    const batchUpdate = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('SET status = ?, fundingConfirmedBy')
    )
    expect(batchUpdate?.[1]).toEqual(expect.arrayContaining(['funded']))
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE orders'))).toBe(false)
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE commissions'))).toBe(
      false
    )
  })

  it('复核驳回不推进订单与佣金，批次退回待付款', async () => {
    const conn: FakeConn = { query: vi.fn() }
    mockReviewTx(conn, 'manager_only')

    await expect(reviewSettlementFunding('b1', 'reject', 'a1', '金额不符')).resolves.toBe('ok')

    const batchUpdate = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('SET status = ?, fundingConfirmedBy')
    )
    expect(batchUpdate?.[1]).toEqual(expect.arrayContaining(['pending_funding']))
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE orders'))).toBe(false)
    expect(conn.query.mock.calls.some((call) => String(call[0]).includes('UPDATE commissions'))).toBe(
      false
    )
  })
})
