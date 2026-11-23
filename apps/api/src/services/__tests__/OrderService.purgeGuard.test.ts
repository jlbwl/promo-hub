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

const makeOrder = (status: string): OrderRow =>
  ({
    id: 'o_1',
    status,
    userId: 'u_1',
    productName: '测试产品',
    productPrice: 100,
    userName: '客户甲',
    userPhone: '13700000000',
    teamName: '测试团队',
    deleted: 1,
  }) as unknown as OrderRow

/** 模拟引用统计：未传入的表全部返回 0 条 */
const referenceRows = (hits: Array<{ label: string; count: number }> = []) => [
  ...hits,
  { label: '佣金记录', count: 0 },
]

describe('purgeOrder 回收站物理删除引用守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder('pending')])
    vi.mocked(purgeOrderData).mockResolvedValue(undefined)
    vi.mocked(query).mockResolvedValue(referenceRows())
  })

  it.each(['approved', 'pending_payment', 'settled'])(
    '%s 状态拒绝永久删除，且不做物理删除',
    async (status) => {
      vi.mocked(readDeletedOrders).mockResolvedValue([makeOrder(status)])

      await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('不可永久删除')
      expect(purgeOrderData).not.toHaveBeenCalled()
      expect(query).not.toHaveBeenCalled()
    }
  )

  it('pending 订单存在佣金快照引用时拒绝永久删除', async () => {
    vi.mocked(query).mockResolvedValue(referenceRows([{ label: '佣金快照', count: 1 }]))

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('结算/佣金关联')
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

  it('无引用时正常物理删除', async () => {
    await orderService.purgeOrder('o_1', 'u_1')

    expect(purgeOrderData).toHaveBeenCalledWith('o_1')
  })

  it('订单不在本人回收站时返回 404 语义错误', async () => {
    vi.mocked(readDeletedOrders).mockResolvedValue([])

    await expect(orderService.purgeOrder('o_1', 'u_1')).rejects.toThrow('不在回收站')
    expect(purgeOrderData).not.toHaveBeenCalled()
  })
})
