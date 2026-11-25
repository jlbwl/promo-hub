import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readEmployeeById: vi.fn(),
  readUser: vi.fn(),
  readOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  restoreOrder: vi.fn(),
  purgeOrder: vi.fn(),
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

import { readDeletedOrders, purgeOrder as purgeOrderData } from '../../data/index.js'
import { query } from '../../db.js'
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

/** 引用统计按 orderId 分组返回：未命中的订单不会出现在结果里 */
const referenceRows = (hits: Array<{ label: string; count: number; orderId?: string }> = []) =>
  hits.map(({ orderId = 'o_1', label, count }) => ({ orderId, label, count }))

const firstReferenceSql = (): string => String(vi.mocked(query).mock.calls[0]?.[0] ?? '')

describe('purgeOrder 回收站物理删除守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder()])
    vi.mocked(purgeOrderData).mockResolvedValue(true)
    vi.mocked(query).mockResolvedValue([])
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
    expect(purgeOrderData).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('状态回退成 pending 但留有审核痕迹时仍拒绝', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ reviewedAt: '2026-11-20 10:00:00' })])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('已有审核记录')
    expect(purgeOrderData).not.toHaveBeenCalled()
  })

  it('已收单订单拒绝永久删除', async () => {
    vi.mocked(query).mockResolvedValue(referenceRows([{ label: '收单记录', count: 1 }]))

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('收单记录 1 条')
    expect(purgeOrderData).not.toHaveBeenCalled()
  })

  it.each(['commissions', 'commission_settlements', 'settlement_items', 'team_tail_settlement_items'])(
    '存在 %s 引用时拒绝永久删除',
    async (table) => {
      vi.mocked(query).mockResolvedValue(referenceRows([{ label: table, count: 1 }]))

      await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow(table)
      expect(purgeOrderData).not.toHaveBeenCalled()
    }
  )

  it('佣金快照不再作为阻断依据：下单即写，随订单一并销毁', async () => {
    await orderService.purgeOrder('o_1', 'u_1')

    const sql = firstReferenceSql()
    expect(sql).not.toContain('commission_snapshots')
    expect(sql).toContain('daily_order_receipts')
    expect(purgeOrderData).toHaveBeenCalledWith('o_1')
  })

  it('删除未命中（并发下状态已变）返回可读冲突而非 500', async () => {
    vi.mocked(purgeOrderData).mockResolvedValue(false)

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('状态已变化')
  })

  it('订单不在本人回收站时返回 404 语义错误', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('不在回收站')
    expect(purgeOrderData).not.toHaveBeenCalled()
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
      purgeBlockedReason: '',
    })
    expect(rows.find((row) => row.id === 'o_rejected')).toMatchObject({
      canPurge: false,
      purgeBlockedReason: '已审核驳回',
    })
    expect(rows.find((row) => row.id === 'o_receipt')).toMatchObject({
      canPurge: false,
      purgeBlockedReason: '收单记录 2 条',
    })
  })

  it('整列已被状态拦截时不做引用统计', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder({ id: 'o_1', status: 'settled' })])

    await orderService.getDeletedOrders('u_1')

    expect(query).not.toHaveBeenCalled()
  })
})
