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

import { readOrder, deleteOrder } from '../../data/index.js'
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
  }) as unknown as OrderRow

/** 引用统计按 orderId 分组返回：未命中的订单不会出现在结果里 */
const referenceRows = (hits: Array<{ label: string; count: number }> = []) =>
  hits.map(({ label, count }) => ({ orderId: 'o_1', label, count }))

describe('adminDeleteOrder 资金状态与引用守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(deleteOrder).mockResolvedValue(undefined)
    vi.mocked(query).mockResolvedValue(referenceRows())
  })

  it.each([
    ['approved', '已进入结算流程'],
    ['pending_payment', '已进入结算流程'],
    ['settled', '已进入结算流程'],
    ['rejected', '已审核驳回'],
    ['merged', '已作为重复单并入主记录'],
  ])(
    '%s 状态拒绝删除，且订单仍保留',
    async (status, reason) => {
      vi.mocked(readOrder).mockResolvedValue(makeOrder(status))

      await expect(orderService.adminDeleteOrder('o_1')).rejects.toThrow(reason)
      expect(deleteOrder).not.toHaveBeenCalled()
      // 状态已足够拦截，不再做引用查询
      expect(query).not.toHaveBeenCalled()
    }
  )

  it('状态可删但存在结算明细引用时拒绝删除', async () => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder('pending'))
    vi.mocked(query).mockResolvedValue(referenceRows([{ label: '结算明细', count: 1 }]))

    await expect(orderService.adminDeleteOrder('o_1')).rejects.toThrow('结算明细 1 条')
    expect(deleteOrder).not.toHaveBeenCalled()
  })

  it.each([
    ['佣金记录', 'commissions'],
    ['佣金结算', 'commission_settlements'],
    ['收单记录', 'daily_order_receipts'],
    ['团队尾款明细', 'team_tail_settlement_items'],
  ])('存在%s引用时拒绝删除（%s）', async (label, table) => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder('pending'))
    vi.mocked(query).mockResolvedValue(referenceRows([{ label, count: 2 }]))

    await expect(orderService.adminDeleteOrder('o_1')).rejects.toThrow(label)
    expect(deleteOrder).not.toHaveBeenCalled()
    expect(String(vi.mocked(query).mock.calls[0][0])).toContain(table)
  })

  it('无资金状态且无任何引用时正常软删', async () => {
    vi.mocked(readOrder).mockResolvedValue(makeOrder('pending'))

    const deleted = await orderService.adminDeleteOrder('o_1')

    expect(deleted.id).toBe('o_1')
    expect(deleteOrder).toHaveBeenCalledWith('o_1')
    // 引用守卫覆盖结算/佣金域的实际表；佣金快照下单即写，不参与拦截
    const sql = String(vi.mocked(query).mock.calls[0][0])
    expect(sql).toContain('settlement_items')
    expect(sql).toContain('commission_settlements')
    expect(sql).toContain('daily_order_receipts')
    expect(sql).not.toContain('commission_snapshots')
    expect(sql).toContain('team_tail_settlement_items')
  })

  it('订单不存在时返回 404 语义错误', async () => {
    vi.mocked(readOrder).mockResolvedValue(null)

    await expect(orderService.adminDeleteOrder('o_x')).rejects.toThrow('订单不存在')
    expect(deleteOrder).not.toHaveBeenCalled()
  })
})
