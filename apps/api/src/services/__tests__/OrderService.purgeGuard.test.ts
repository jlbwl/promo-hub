import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readEmployeeById: vi.fn(),
  readUser: vi.fn(),
  readOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  restoreOrder: vi.fn(),
  restoreOrderStockTx: vi.fn(),
  purgeOrderTx: vi.fn(),
  updateOrder: vi.fn(),
  insertOrder: vi.fn(),
  deleteOrder: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readOrderUserOptions: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  findDuplicateOrder: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn(),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn(),
  readMergedOrders: vi.fn(),
  insertCommissionSnapshotTx: vi.fn(),
  completeOrderTx: vi.fn(),
  rejectOrderSettlementTx: vi.fn(),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
}))

import { deleteOrder, readOrder, readProduct, readDeletedOrders, purgeOrderTx } from '../../data/index.js'
import { query, withTransaction } from '../../db.js'
import { orderService } from '../OrderService.js'
import type { OrderRow } from '../../data-memory.js'

const makeOrder = (overrides: Partial<OrderRow> = {}): OrderRow => ({
  id: 'o_1',
  status: 'pending',
  userId: 'u_1',
  productName: '测试产品',
  productPrice: 100,
  userName: '客户甲',
  userPhone: '13700000000',
  teamName: '测试团队',
  deleted: 1,
  ...overrides,
} as unknown as OrderRow)

/**
 * 与 OrderService.ORDER_FINANCIAL_REFERENCES 一一对应的期望清单。
 * 这里刻意重复而不是从被测模块导入：清单被删行时必须变红。
 */
const REFERENCE_TABLES: Array<[table: string, label: string]> = [
  ['settlement_items', '结算明细'],
  ['commission_settlements', '佣金结算'],
  ['commission_settlement_operations', '佣金结算操作'],
  ['commission_settlement_vouchers', '佣金结算凭证'],
  ['commissions', '佣金记录'],
  ['daily_order_receipts', '收单记录'],
  ['order_refunds', '退款记录'],
  ['prepay_refund_tasks', '预付退款任务'],
  ['team_tail_settlement_items', '团队尾款明细'],
  ['wallet_record', '拉新钱包流水'],
]

/** 引用统计按 orderId 分组返回：未命中的订单不会出现在结果里 */
const referenceRows = (hits: Array<{ label: string; count: number; orderId?: string }> = []) =>
  hits.map(({ orderId = 'o_1', label, count }) => ({ orderId, label, count }))

const firstReferenceSql = (): string => String(vi.mocked(query).mock.calls[0]?.[0] ?? '')
const firstReferenceParams = (): unknown[] => (vi.mocked(query).mock.calls[0]?.[1] as unknown[]) ?? []

/** 让被 mock 的事务按真实语义执行回调：抛错必须冒泡，删除才不会假成功 */
const runTransaction = () => {
  const conn = { query: vi.fn() }
  vi.mocked(withTransaction).mockImplementation(async (fn) => fn(conn as never))
  return conn
}

describe('物理删除守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder()])
    vi.mocked(purgeOrderTx).mockResolvedValue({ ok: true })
    vi.mocked(query).mockResolvedValue([])
    runTransaction()
  })

  it.each([
    ['approved', '已进入结算流程'],
    ['pending_payment', '已进入结算流程'],
    ['settled', '已进入结算流程'],
    ['rejected', '已审核驳回'],
    ['merged', '已作为重复单并入主记录'],
  ])('%s 状态拒绝永久删除并给出原因，且不做引用统计', async (status, reason) => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ status })])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('不可永久删除')
    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow(reason)
    expect(purgeOrderTx).not.toHaveBeenCalled()
    expect(withTransaction).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('状态回退成 pending 但留有审核痕迹时仍拒绝', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ reviewedAt: '2026-11-20 10:00:00' })])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('已有审核记录')
    expect(purgeOrderTx).not.toHaveBeenCalled()
  })

  it.each(REFERENCE_TABLES)('%s 引用按真实文案拒绝永久删除', async (table, label) => {
    vi.mocked(query).mockResolvedValue(referenceRows([{ label, count: 1 }]))

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow(`${label} 1 条`)
    expect(purgeOrderTx).not.toHaveBeenCalled()
    // 断言被测 SQL 真的扫了这张表，而不是只回显 mock 里的文案
    expect(firstReferenceSql()).toContain(`FROM ${table} WHERE orderId IN (`)
  })

  it('引用统计一次按订单聚合，订单号走占位符', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ id: 'o_1' }), makeOrder({ id: 'o_2' })])

    await orderService.getDeletedOrders('u_1')

    expect(query).toHaveBeenCalledTimes(1)
    // 每张引用表各绑定一次完整 id 列表，且顺序与 SQL 分支一致
    expect(firstReferenceParams()).toHaveLength(REFERENCE_TABLES.length * 2)
    expect(firstReferenceParams()).toEqual([
      'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2',
      'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2', 'o_1', 'o_2',
    ])
    expect(firstReferenceSql()).not.toContain("'o_1'")
  })

  it('佣金快照不作为阻断依据：下单即写，随订单一并销毁', async () => {
    await orderService.purgeOrder('o_1', 'u_1')

    const sql = firstReferenceSql()
    expect(sql).not.toContain('commission_snapshots')
    expect(sql).toContain('daily_order_receipts')
  })

  it('删除在事务内执行，并把引用表清单交给数据层复查', async () => {
    await orderService.purgeOrder('o_1', 'u_1')

    expect(withTransaction).toHaveBeenCalledTimes(1)
    const input = vi.mocked(purgeOrderTx).mock.calls[0]?.[1]
    expect(input?.orderId).toBe('o_1')
    expect(input?.referenceTables).toEqual(REFERENCE_TABLES.map(([table]) => table))
  })

  it.each([
    ['ORDER_NOT_PURGEABLE', '状态已变化'],
    ['FINANCIAL_REFERENCE_APPEARED', '状态已变化'],
  ] as const)('事务内复查返回 %s 时按业务冲突返回 400 而非 500', async (reason, message) => {
    vi.mocked(purgeOrderTx).mockResolvedValue({ ok: false, reason })

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow(message)
  })

  it('事务回调抛错时错误冒泡，不被当作删除成功', async () => {
    vi.mocked(withTransaction).mockImplementation(async (fn) => {
      await fn({ query: vi.fn() } as never)
      throw new Error('rollback 失败')
    })

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('rollback 失败')
  })

  it('下单扣减过库存的订单在删除成功后回补同一产品', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ productId: 'p_1', stockDeducted: 1 })])
    vi.mocked(readProduct).mockResolvedValue({ id: 'p_1', stock: 3 } as never)

    await orderService.purgeOrder('o_1', 'u_1')

    expect(vi.mocked(purgeOrderTx).mock.calls[0]?.[1]).toMatchObject({ stockRestoreProductId: 'p_1' })
  })

  it('不限量商品从未扣减库存，永久删除时不回补（避免 -1 漂移）', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ productId: 'p_1', stockDeducted: 0 })])
    vi.mocked(readProduct).mockResolvedValue({ id: 'p_1', stock: -1 } as never)

    await orderService.purgeOrder('o_1', 'u_1')

    expect(vi.mocked(purgeOrderTx).mock.calls[0]?.[1]).toMatchObject({ stockRestoreProductId: undefined })
  })

  it('返回被销毁的订单行：库里已无此单，审计只能取删除前快照', async () => {
    const order = await orderService.purgeOrder('o_1', 'u_1')

    expect(order).toMatchObject({ id: 'o_1', productName: '测试产品' })
  })

  it('订单不在本人回收站时返回 404 语义错误', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('不在回收站')
    expect(purgeOrderTx).not.toHaveBeenCalled()
  })
})

describe('软删除守卫（与永久删除同一口径）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(query).mockResolvedValue([])
  })

  it('未审核未收单的 pending 订单可进入回收站', async () => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder({ deleted: 0 }))

    await orderService.deleteUserOrder('o_1', 'u_1')

    expect(deleteOrder).toHaveBeenCalledWith('o_1')
  })

  it.each([
    ['approved', '已进入结算流程'],
    ['rejected', '已审核驳回'],
    ['merged', '已作为重复单并入主记录'],
  ])('%s 状态拒绝软删除，订单不被标记删除', async (status, reason) => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder({ status, deleted: 0 }))

    await expect(orderService.deleteUserOrder('o_1', 'u_1')).rejects.toThrow(reason)
    await expect(orderService.deleteUserOrder('o_1', 'u_1')).rejects.toThrow('请联系管理员')
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it('已收单的 pending 订单拒绝软删除并给出引用来源', async () => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder({ deleted: 0 }))
    vi.mocked(query).mockResolvedValue(referenceRows([{ label: '收单记录', count: 1 }]))

    await expect(orderService.deleteUserOrder('o_1', 'u_1')).rejects.toThrow('收单记录 1 条')
    expect(String(vi.mocked(query).mock.calls[0]?.[0])).toContain('FROM daily_order_receipts')
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it('非本人订单返回 403，且不进入守卫查询', async () => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder({ userId: 'u_other', deleted: 0 }))

    await expect(orderService.deleteUserOrder('o_1', 'u_1')).rejects.toThrow('无权操作此订单')
    expect(query).not.toHaveBeenCalled()
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it('订单不存在时返回 404 语义错误', async () => {
    vi.mocked(readOrder).mockResolvedValue(null)

    await expect(orderService.deleteUserOrder('o_x', 'u_1')).rejects.toThrow('订单不存在')
    expect(deleteOrder).not.toHaveBeenCalled()
  })
})

describe('getDeletedOrders 下发永久删除判定', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(query).mockResolvedValue([])
  })

  it('逐行标记 canPurge 与原因，可删行原因为空', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([
      makeOrder({ id: 'o_pending' }),
      makeOrder({ id: 'o_rejected', status: 'rejected' }),
      makeOrder({ id: 'o_receipt' }),
    ])
    vi.mocked(query).mockResolvedValue(
      referenceRows([{ orderId: 'o_receipt', label: '收单记录', count: 2 }])
    )

    const rows = await orderService.getDeletedOrders('u_1')

    expect(rows.find((row) => row.id === 'o_pending')).toMatchObject({
      canPurge: true,
      purgeBlockers: [],
    })
    expect(rows.find((row) => row.id === 'o_rejected')).toMatchObject({
      canPurge: false,
      // 状态类阻断没有条数，count 记 0，由展示层决定怎么念
      purgeBlockers: [{ label: '已审核驳回', count: 0 }],
    })
    expect(rows.find((row) => row.id === 'o_receipt')).toMatchObject({
      canPurge: false,
      purgeBlockers: [{ label: '收单记录', count: 2 }],
    })
  })

  it('整列已被状态拦截时不做引用统计', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ id: 'o_1', status: 'settled' })])

    await orderService.getDeletedOrders('u_1')

    expect(query).not.toHaveBeenCalled()
  })
})
