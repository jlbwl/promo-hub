import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import { deriveStageState, markOrderCompletedTx } from '../commissionSettlement.js'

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
  adminId: 'a1',
  adminName: '管理员甲',
  operatorRole: 'admin',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

const orderRow = {
  id: 'o1',
  payoutBatchId: null,
  status: 'approved',
  completedAt: null,
  userName: '张三',
  userPhone: '13400000000',
  fundAccount: '6222000011112222',
  productName: '产品A',
  optionLabel: '规格1',
}

const snapshotRow = {
  id: 'snap_1',
  prepayAmountCents: 5970,
  tailAmountCents: 13930,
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
  productNameSnapshot: '产品A / 规格1',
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
  createdAt: '2026-11-21 11:00:00',
}

const completedAtRow = { completedAt: '2026-11-21 11:00:00' }
const writeResult = { affectedRows: 1 }

function hasSql(conn: FakeConn, fragment: string): boolean {
  return sqls(conn).some((sql) => sql.includes(fragment))
}

describe('deriveStageState 阶段状态推导', () => {
  it('冲正/抵扣终态优先于已打款；cancel 多于 restore 视为取消', () => {
    expect(deriveStageState(['mark_paid', 'reverse'])).toBe('reversed')
    expect(deriveStageState(['mark_paid', 'offset'])).toBe('offset')
    expect(deriveStageState(['mark_paid', 'cancel'])).toBe('canceled')
    expect(deriveStageState([])).toBe('pending')
    expect(deriveStageState(['cancel'])).toBe('canceled')
    expect(deriveStageState(['cancel', 'restore'])).toBe('pending')
  })
})

describe('markOrderCompletedTx 确认完成与尾款', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('生成一条 tail 流水，金额取快照尾款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[snapshotRow]],
      [[prepayRow]],
      [[]],
      [writeResult],
      [[completedAtRow]],
      [[]],
      [writeResult],
      [[tailRow]],
      [[]],
      [[
        { id: prepayRow.id, settleStage: 'prepay' },
        { id: tailRow.id, settleStage: 'tail' },
      ]],
      [[]],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: { settlementId: tailRow.id, amountCents: 13930, status: 'pending' },
      settled: false,
    })
    expect(result.ok && result.completedAt).toContain('2026-11-21')

    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlements')
    )
    expect(insertCall).toBeTruthy()
    expect(insertCall?.[1]).toContain('tail:o1')
    expect(insertCall?.[1]).toContain(13930)
  })

  it('重复确认完成保持幂等，不产生第二条 tail', async () => {
    const conn = setupConn([
      [[{ ...orderRow, completedAt: '2026-11-21 11:00:00' }]],
      [[tailRow]],
      [[]],
      [[
        { id: prepayRow.id, settleStage: 'prepay' },
        { id: tailRow.id, settleStage: 'tail' },
      ]],
      [[]],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: { settlementId: tailRow.id, amountCents: 13930, status: 'pending' },
      settled: false,
    })
    expect(hasSql(conn, 'INSERT INTO commission_settlements')).toBe(false)
    expect(hasSql(conn, 'UPDATE orders SET completedAt')).toBe(false)
  })

  it('旧批次订单只写完成时间，不生成尾款', async () => {
    const conn = setupConn([
      [[{ ...orderRow, payoutBatchId: 'b1' }]],
      [writeResult],
      [[completedAtRow]],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: null,
      skipReason: 'ORDER_IN_LEGACY_BATCH',
      settled: false,
    })
    expect(hasSql(conn, 'INSERT INTO commission_settlements')).toBe(false)
    expect(hasSql(conn, 'FROM commission_snapshots')).toBe(false)
  })

  it('无快照的历史订单只写完成时间', async () => {
    const conn = setupConn([[[orderRow]], [[]], [writeResult], [[completedAtRow]]])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: null,
      skipReason: 'SNAPSHOT_MISSING',
      settled: false,
    })
    expect(hasSql(conn, 'INSERT INTO commission_settlements')).toBe(false)
  })

  it('100% 预付时跳过尾款，预付已打款则立即结算', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[{ ...snapshotRow, tailAmountCents: 0 }]],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [writeResult],
      [[completedAtRow]],
      [[{ id: prepayRow.id, settleStage: 'prepay' }]],
      [[{ settlementId: prepayRow.id, action: 'mark_paid' }]],
      [writeResult],
      [writeResult],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: null,
      skipReason: 'TAIL_DISABLED',
      settled: true,
    })
    expect(hasSql(conn, 'INSERT INTO commission_settlements')).toBe(false)
    expect(hasSql(conn, "SET status = 'settled'")).toBe(true)
    expect(hasSql(conn, 'UPDATE commissions')).toBe(true)
  })

  it('预付尚未生成时自动补建预付并生成尾款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[snapshotRow]],
      [[]],
      [writeResult],
      [[prepayRow]],
      [writeResult],
      [[completedAtRow]],
      [[]],
      [writeResult],
      [[tailRow]],
      [[
        { id: prepayRow.id, settleStage: 'prepay' },
        { id: tailRow.id, settleStage: 'tail' },
      ]],
      [[]],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: { settlementId: tailRow.id, amountCents: 13930, status: 'pending' },
    })
    const prepayInsert = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlements') &&
      (call[1] as unknown[]).includes('prepay:o1')
    )
    expect(prepayInsert).toBeTruthy()
    expect(prepayInsert?.[1]).toContain(5970)
  })

  it('预付已取消时恢复预付并生成尾款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[snapshotRow]],
      [[prepayRow]],
      [[{ settlementId: prepayRow.id, action: 'cancel' }]],
      [writeResult],
      [writeResult],
      [[completedAtRow]],
      [[]],
      [writeResult],
      [[tailRow]],
      [[
        { id: prepayRow.id, settleStage: 'prepay' },
        { id: tailRow.id, settleStage: 'tail' },
      ]],
      [[]],
    ])

    const result = await markOrderCompletedTx(input)

    expect(result).toMatchObject({
      ok: true,
      tail: { settlementId: tailRow.id, amountCents: 13930, status: 'pending' },
    })
    const restoreCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations') &&
      (call[1] as unknown[]).includes('restore')
    )
    expect(restoreCall).toBeTruthy()
  })

  it('驳回订单拒绝完成', async () => {
    const conn = setupConn([[[{ ...orderRow, status: 'rejected' }]]])

    const result = await markOrderCompletedTx(input)

    expect(result).toEqual({ ok: false, reason: 'ORDER_REJECTED' })
    expect(conn.query).toHaveBeenCalledTimes(1)
  })

  it('已结算订单拒绝重复确认', async () => {
    setupConn([[[{ ...orderRow, status: 'settled' }]]])

    const result = await markOrderCompletedTx(input)

    expect(result).toEqual({ ok: false, reason: 'ORDER_ALREADY_SETTLED' })
  })

  it('订单不存在时返回不可完成', async () => {
    setupConn([[[]]])

    const result = await markOrderCompletedTx(input)

    expect(result).toEqual({ ok: false, reason: 'ORDER_NOT_COMPLETABLE' })
  })
})
