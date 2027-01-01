import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  derivePrepayState,
  insertCommissionSnapshotTx,
  listCommissionSettlements,
  markOrderReceivedTx,
  readPrepayRefundTasks,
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
      // 收单联动交单标记：内部维护的派生状态，测试队列无需逐条消耗
      if (String(sql).includes('SET o.submitted = 1')) {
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

const input = {
  orderId: 'o1',
  received: true,
  adminId: 'a1',
  adminName: '管理员甲',
  operatorRole: 'admin',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

const orderRow = {
  id: 'o1',
  payoutBatchId: null,
  userName: '张三',
  userPhone: '13400000000',
  fundAccount: '6222000011112222',
  productName: '产品A',
  optionLabel: '规格1',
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

const receiptRow = [{ markedByName: '管理员甲', markedAt: '2026-11-21 10:00:00' }]

const insertResult = { affectedRows: 1 }

function sqls(conn: FakeConn): string[] {
  return conn.query.mock.calls.map((call) => String(call[0]))
}

describe('derivePrepayState 预付状态推导', () => {
  it('已打款优先于取消', () => {
    expect(derivePrepayState(['mark_paid', 'cancel'])).toBe('canceled')
  })

  it('无动作视为待打款', () => {
    expect(derivePrepayState([])).toBe('pending')
  })

  it('cancel 多于 restore 视为已取消', () => {
    expect(derivePrepayState(['cancel'])).toBe('canceled')
    expect(derivePrepayState(['cancel', 'restore'])).toBe('pending')
    expect(derivePrepayState(['cancel', 'restore', 'cancel'])).toBe('canceled')
  })
})

describe('insertCommissionSnapshotTx 快照写入', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calcFactors 以 JSON 字符串写入，金额保持整数分', async () => {
    const conn = setupConn([insertResult])
    await insertCommissionSnapshotTx(conn, {
      id: 'snap_1',
      orderId: 'o1',
      productId: 'p1',
      productNameSnapshot: '产品A',
      productPriceCents: 19900,
      channelPriceCents: 19900,
      prepayRatio: 30,
      prepayAmountCents: 5970,
      tailAmountCents: 13930,
      calcFactors: { schemaVersion: 1 },
    })

    const params = conn.query.mock.calls[0][1] as unknown[]
    expect(String(conn.query.mock.calls[0][0])).toContain('INSERT INTO commission_snapshots')
    expect(params[4]).toBe(19900)
    // 双写：分镜像之后紧跟元镜像
    expect(params[5]).toBe(199)
    expect(params[6]).toBe(19900)
    expect(params[7]).toBe(199)
    expect(params[8]).toBe(30)
    // v1 快照：基础比例回填为最终比例，等级加点与特批为 0
    expect(params[13]).toBe(30)
    expect(params[14]).toBe(0)
    expect(params[15]).toBe(0)
    expect(params[16]).toBe('')
    expect(params[17]).toBe(0)
    expect(params[18]).toBe(JSON.stringify({ schemaVersion: 1 }))
  })

  it('v2 快照落库基础比例、等级加点、等级码与冻结标记', async () => {
    const conn = setupConn([insertResult])
    await insertCommissionSnapshotTx(conn, {
      id: 'snap_2',
      orderId: 'o2',
      productId: 'p1',
      productNameSnapshot: '产品A',
      productPriceCents: 19900,
      channelPriceCents: 20100,
      prepayRatio: 70,
      prepayAmountCents: 13930,
      tailAmountCents: 5970,
      basePrepayRatio: 60,
      levelBonusPoints: 10,
      specialBonusPoints: 0,
      levelCodeSnapshot: 'silver',
      prepayFrozenSnapshot: false,
      calcFactors: { schemaVersion: 2, appliedBonusPoints: 10 },
    })

    const params = conn.query.mock.calls[0][1] as unknown[]
    // 渠道价与放单价各自落库，渠道价不参与佣金拆分
    expect(params[4]).toBe(19900)
    expect(params[6]).toBe(20100)
    expect(params[8]).toBe(70)
    expect(params[13]).toBe(60)
    expect(params[14]).toBe(10)
    expect(params[15]).toBe(0)
    expect(params[16]).toBe('silver')
    expect(params[17]).toBe(0)
    expect(params[18]).toBe(
      JSON.stringify({ schemaVersion: 2, appliedBonusPoints: 10 })
    )
  })
})

describe('markOrderReceivedTx 收单与预付', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('无快照（历史订单）时只写收单标记，不生成预付', async () => {
    setupConn([[[orderRow]], [[]], [insertResult], [receiptRow], [[]]])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({
      ok: true,
      received: true,
      skipReason: 'SNAPSHOT_MISSING',
      prepay: null,
    })
  })

  it('标记已收单时同事务把未交单订单补为已交单', async () => {
    const conn = setupConn([[[orderRow]], [[]], [insertResult], [receiptRow], [[]]])

    const result = await markOrderReceivedTx(input)

    expect(result.ok).toBe(true)
    const linkage = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('SET o.submitted = 1')
    )
    expect(linkage).toBeTruthy()
    const sql = String(linkage?.[0])
    expect(sql).toContain('JOIN daily_order_receipts r ON r.orderId = o.id')
    expect(sql).toContain('COALESCE(o.submittedAt, r.markedAt)')
    expect(sql).toContain('o.submitted = 0')
    expect(linkage?.[1]).toEqual(['o1'])
  })

  it('收单标记复用 dailyOrderReceipt 的唯一 upsert 实现，且写在调用方事务连接上', async () => {
    const conn = setupConn([[[orderRow]], [[]], [insertResult], [receiptRow], [[]]])

    await markOrderReceivedTx(input)

    const calls = conn.query.mock.calls.map((call) => String(call[0]))
    // 同一份 upsert SQL 只出现一次（不允许事务内再留抄本）
    expect(calls.filter((sql) => sql.includes('INSERT INTO daily_order_receipts')).length).toBe(1)
    expect(
      calls.some((sql) => sql.includes('ON DUPLICATE KEY UPDATE markedBy = VALUES(markedBy)'))
    ).toBe(true)
    // 必须复用调用方事务，禁止绕开事务走连接池
    expect(dbMocks.query).not.toHaveBeenCalled()
    expect(dbMocks.queryOne).not.toHaveBeenCalled()
  })

  it('比例为 0 或预付金额为 0 时不生成预付', async () => {
    setupConn([
      [[orderRow]],
      [[]],
      [insertResult],
      [receiptRow],
      [[{ prepayRatio: '0.00', prepayAmountCents: 0 }]],
    ])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({ ok: true, skipReason: 'PREPAY_DISABLED', prepay: null })
  })

  it('订单已在旧结算批次时跳过预付', async () => {
    setupConn([[[{ ...orderRow, payoutBatchId: 'b1' }]], [[]], [insertResult], [receiptRow]])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({ ok: true, skipReason: 'ORDER_IN_LEGACY_BATCH', prepay: null })
  })

  it('比例有效时生成一条 prepay 流水，幂等键固定', async () => {
    const snapshot = {
      id: 'snap_1',
      prepayRatio: '30.00',
      prepayAmountCents: 5970,
    }
    const conn = setupConn([
      [[orderRow]],
      [[]],
      [insertResult],
      [receiptRow],
      [[snapshot]],
      [[snapshot]],
      [insertResult],
    ])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({
      ok: true,
      received: true,
      prepay: { settlementId: expect.any(String), amountCents: 5970, status: 'pending' },
    })
    const insertCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlements')
    )
    expect(insertCall).toBeTruthy()
    const params = insertCall?.[1] as unknown[]
    expect(params).toContain('prepay:o1')
    expect(params).toContain(5970)
  })

  it('重复标记同一订单不会产生第二条预付', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[prepayRow]],
      [insertResult],
      [receiptRow],
      [[]],
    ])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({ ok: true, prepay: { status: 'pending', amountCents: 5970 } })
    expect(sqls(conn).some((sql) => sql.includes('INSERT INTO commission_settlements'))).toBe(false)
  })

  it('取消未打款的预付写入 cancel 动作并删除收单标记', async () => {
    const conn = setupConn([[[orderRow]], [[prepayRow]], [[]], [insertResult], [insertResult]])

    const result = await markOrderReceivedTx({ ...input, received: false })

    expect(result).toMatchObject({ ok: true, received: false, prepay: { status: 'canceled' } })
    const opCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(opCall?.[1]).toContain('cancel')
    expect(sqls(conn).some((sql) => sql.includes('DELETE FROM daily_order_receipts'))).toBe(true)
    // 取消收单不回退交单标记：工作室已经交过单，只是平台撤销收单确认
    expect(sqls(conn).some((sql) => sql.includes('SET o.submitted = 1'))).toBe(false)
  })

  it('已打款的预付不允许取消收单', async () => {
    setupConn([[[orderRow]], [[prepayRow]], [[{ action: 'mark_paid' }]]])

    const result = await markOrderReceivedTx({ ...input, received: false })

    expect(result).toEqual({ ok: false, reason: 'PREPAY_ALREADY_PAID' })
  })

  it('取消后再次标记写入 restore，状态回到待打款', async () => {
    const conn = setupConn([
      [[orderRow]],
      [[prepayRow]],
      [insertResult],
      [receiptRow],
      [[{ action: 'cancel' }]],
      [insertResult],
    ])

    const result = await markOrderReceivedTx(input)

    expect(result).toMatchObject({ ok: true, prepay: { status: 'pending' } })
    const opCall = conn.query.mock.calls.find((call) =>
      String(call[0]).includes('INSERT INTO commission_settlement_operations')
    )
    expect(opCall?.[1]).toContain('restore')
  })

  it('订单不存在或不可标记时返回失败', async () => {
    setupConn([[[]]])

    await expect(markOrderReceivedTx(input)).resolves.toEqual({
      ok: false,
      reason: 'ORDER_NOT_MARKABLE',
    })
  })
})

/**
 * 关键词 LIKE 语义（P3-2）：用户输入里的 % / _ / \ 必须按字面量匹配。
 *
 * 参数化只防注入，不防通配符：直接拼 `%${keyword}%` 时 `%` 会退化为「任意内容」、
 * `_` 会退化为「任意单字符」，筛选结果与用户预期不符，还可能退化成全表扫描。
 * 统一走 likeContains（转义 % _ !）+ 显式 ESCAPE '!'，与订单列表口径一致。
 */
describe('关键词 LIKE 转义（退款任务 / 核销列表）', () => {
  const paramsOfFirstQuery = () => (dbMocks.query.mock.calls[0][1] || []) as unknown[]

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('退款任务：% 与 _ 按字面量匹配，四个字段共用同一转义参数', async () => {
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])

    await readPrepayRefundTasks({ keyword: '50%_off', page: 1, pageSize: 10 })

    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain("LIKE ? ESCAPE '!'")
    // 四个 LIKE 各自带 ESCAPE，参数是同一个已转义模式
    expect(sql.match(/ESCAPE '!'/g)).toHaveLength(4)
    expect(paramsOfFirstQuery().filter((item) => item === '%50!%!_off%')).toHaveLength(4)
  })

  it('退款任务：反斜杠按字面量匹配（转义符是 ! 而不是 \）', async () => {
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])

    await readPrepayRefundTasks({ keyword: 'a\\b', page: 1, pageSize: 10 })

    // 反斜杠不受 NO_BACKSLASH_ESCAPES 影响，也不需要二次转义
    expect(paramsOfFirstQuery()[0]).toBe('%a\\b%')
  })

  it('退款任务：普通关键词结果不变，仍是包含匹配', async () => {
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])

    await readPrepayRefundTasks({ keyword: '张三', page: 1, pageSize: 10 })

    expect(paramsOfFirstQuery().slice(0, 4)).toEqual(['%张三%', '%张三%', '%张三%', '%张三%'])
  })

  it('核销列表：% 被转义，COUNT 与列表共用同一份 where', async () => {
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])

    await listCommissionSettlements({ keyword: '10%', page: 1, pageSize: 20 })

    const countSql = String(dbMocks.query.mock.calls[0][0])
    expect(countSql).toContain("LIKE ? ESCAPE '!'")
    expect(paramsOfFirstQuery().filter((item) => item === '%10!%%')).toHaveLength(4)
    // 列表 SQL 与 COUNT 同 where，参数一致
    const listParams = (dbMocks.query.mock.calls[1][1] || []) as unknown[]
    expect(listParams.slice(0, 4)).toEqual(['%10!%%', '%10!%%', '%10!%%', '%10!%%'])
  })

  it('核销列表：_ 按字面量匹配，普通关键词保持包含匹配', async () => {
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])

    await listCommissionSettlements({ keyword: 'p_1', page: 1, pageSize: 20 })
    expect(paramsOfFirstQuery()[0]).toBe('%p!_1%')

    vi.clearAllMocks()
    dbMocks.query.mockResolvedValueOnce([{ total: 0 }]).mockResolvedValueOnce([])
    await listCommissionSettlements({ keyword: '张三', page: 1, pageSize: 20 })
    expect(paramsOfFirstQuery()[0]).toBe('%张三%')
  })
})
