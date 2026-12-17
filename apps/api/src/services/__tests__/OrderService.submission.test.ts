import { describe, it, expect, vi, beforeEach } from 'vitest'
import { orderService } from '../OrderService.js'

vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

// Mock 数据层：交单相关四个函数 + 模块内其它引用仅占位（本文件不涉及其调用路径）
vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readUser: vi.fn(),
  insertOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  restoreOrder: vi.fn(),
  restoreOrderStockTx: vi.fn(),
  purgeOrderTx: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateOrder: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn(),
  findRecentOrderForCompoundWindow: vi.fn(),
  findDuplicateOrder: vi.fn(),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn(),
  insertCommissionSnapshotTx: vi.fn(),
  completeOrderTx: vi.fn(),
  rejectOrderSettlementTx: vi.fn(),
  readMergedOrders: vi.fn(),
  markOrdersSubmitted: vi.fn(),
  softDeleteStaleUnsubmittedOrders: vi.fn(),
  readSubmissionSummary: vi.fn(),
  saveUserOrderRemark: vi.fn(),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  withTransaction: vi.fn(async (fn: (conn: { query: ReturnType<typeof vi.fn> }) => Promise<unknown>) => fn({ query: vi.fn() })),
}))

import {
  markOrdersSubmitted,
  softDeleteStaleUnsubmittedOrders,
  readSubmissionSummary,
  saveUserOrderRemark,
} from '../../data/index.js'

describe('OrderService 用户端交单', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('submitOrders 交单', () => {
    it('指定式：透传 orderIds 并按产品分组计数', async () => {
      vi.mocked(markOrdersSubmitted).mockResolvedValue([
        { id: 'o_1', productName: '产品A', optionLabel: '选项1' },
        { id: 'o_2', productName: '产品A', optionLabel: '选项1' },
        { id: 'o_3', productName: '产品B', optionLabel: '' },
      ])

      const result = await orderService.submitOrders('u_1', { orderIds: ['o_1', 'o_2', 'o_3'] })

      expect(vi.mocked(markOrdersSubmitted)).toHaveBeenCalledWith({
        userId: 'u_1',
        orderIds: ['o_1', 'o_2', 'o_3'],
        excludeIds: undefined,
      })
      expect(result.submittedCount).toBe(3)
      expect(result.groups).toEqual([
        { productName: '产品A', optionLabel: '选项1', count: 2 },
        { productName: '产品B', optionLabel: '', count: 1 },
      ])
    })

    it('排除式：透传 excludeIds，orderIds 置空', async () => {
      vi.mocked(markOrdersSubmitted).mockResolvedValue([
        { id: 'o_1', productName: '产品A', optionLabel: '' },
      ])

      const result = await orderService.submitOrders('u_1', { excludeIds: ['o_x'] })

      expect(vi.mocked(markOrdersSubmitted)).toHaveBeenCalledWith({
        userId: 'u_1',
        orderIds: undefined,
        excludeIds: ['o_x'],
      })
      expect(result.submittedCount).toBe(1)
    })

    it('两种模式都不传时拒绝', async () => {
      await expect(orderService.submitOrders('u_1', {})).rejects.toThrow('请选择要交单的订单')
      expect(vi.mocked(markOrdersSubmitted)).not.toHaveBeenCalled()
    })

    it('逐单备注透传数据层，未提供时不带 remarks 键', async () => {
      vi.mocked(markOrdersSubmitted).mockResolvedValue([
        { id: 'o_1', productName: '复合码产品', optionLabel: '任务A' },
      ])

      await orderService.submitOrders('u_1', {
        excludeIds: [],
        remarks: { o_1: '子任务A' },
      })

      expect(vi.mocked(markOrdersSubmitted)).toHaveBeenCalledWith({
        userId: 'u_1',
        orderIds: undefined,
        excludeIds: [],
        remarks: { o_1: '子任务A' },
      })

      vi.mocked(markOrdersSubmitted).mockClear()
      await orderService.submitOrders('u_1', { excludeIds: [] })
      expect(vi.mocked(markOrdersSubmitted).mock.calls[0][0]).not.toHaveProperty('remarks')
    })

    it('无可交单订单时返回零计数与空分组', async () => {
      vi.mocked(markOrdersSubmitted).mockResolvedValue([])

      const result = await orderService.submitOrders('u_1', { excludeIds: [] })

      expect(result).toEqual({ submittedCount: 0, groups: [] })
    })
  })

  describe('unsubmitOrders 撤回交单（复用一键撤销守卫）', () => {
    it('透传一键撤销的撤销数与跳过明细，并单独给出已收单条数', async () => {
      const spy = vi.spyOn(orderService, 'revokeAllSubmittedOrders').mockResolvedValue({
        revoked: 1,
        skipped: 2,
        skippedReasons: [
          { reason: '已收单，不可撤销', count: 1, orderIds: ['o_2'] },
          { reason: '已审核驳回', count: 1, orderIds: ['o_3'] },
        ],
      })

      const result = await orderService.unsubmitOrders('u_1', ['o_1', 'o_2', 'o_3'])

      // 与一键撤销同一次判定，不存在第二条独立 SQL
      expect(spy).toHaveBeenCalledWith('u_1', ['o_1', 'o_2', 'o_3'])
      expect(result).toEqual({
        updated: 1,
        skippedReceived: 1,
        skipped: 2,
        skippedReasons: [
          { reason: '已收单，不可撤销', count: 1, orderIds: ['o_2'] },
          { reason: '已审核驳回', count: 1, orderIds: ['o_3'] },
        ],
      })
      spy.mockRestore()
    })

    it('无跳过时不产生 skippedReasons 噪音', async () => {
      const spy = vi
        .spyOn(orderService, 'revokeAllSubmittedOrders')
        .mockResolvedValue({ revoked: 2, skipped: 0, skippedReasons: [] })

      const result = await orderService.unsubmitOrders('u_1', ['o_1', 'o_2'])

      expect(result).toEqual({ updated: 2, skippedReceived: 0, skipped: 0, skippedReasons: [] })
      spy.mockRestore()
    })

    it('空 ID 列表直接拒绝，不触达撤销判定', async () => {
      const spy = vi.spyOn(orderService, 'revokeAllSubmittedOrders')

      await expect(orderService.unsubmitOrders('u_1', [])).rejects.toThrow('请选择要撤回的订单')
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    })
  })

  describe('cleanupStaleUnsubmittedOrders 保质期清理', () => {
    it('以 3 天前为阈值调用数据层，并返回清理数量', async () => {
      vi.mocked(softDeleteStaleUnsubmittedOrders).mockResolvedValue(3)

      const before = Date.now()
      const count = await orderService.cleanupStaleUnsubmittedOrders('u_1')

      expect(count).toBe(3)
      const [staleBefore, userId] = vi.mocked(softDeleteStaleUnsubmittedOrders).mock.calls[0]
      expect(userId).toBe('u_1')
      // 阈值应落在「调用前 3 天」附近（允许秒级误差）
      // staleBefore 是北京墙钟（formatMySQLDateTime 固定 +08:00），
      // 解析时必须显式带时区，否则 CI（UTC 环境）会差出 8 小时
      const threshold = new Date(String(staleBefore).replace(' ', 'T') + '+08:00').getTime()
      const expected = before - 3 * 24 * 60 * 60 * 1000
      expect(Math.abs(threshold - expected)).toBeLessThan(60 * 1000)
    })

    it('不传 userId 时全量清理（管理端每日收单触发）', async () => {
      vi.mocked(softDeleteStaleUnsubmittedOrders).mockResolvedValue(10)

      const count = await orderService.cleanupStaleUnsubmittedOrders()

      expect(count).toBe(10)
      expect(vi.mocked(softDeleteStaleUnsubmittedOrders).mock.calls[0][1]).toBeUndefined()
    })
  })

  describe('getSubmissionSummary 汇总计数', () => {
    it('透传数据层计数', async () => {
      vi.mocked(readSubmissionSummary).mockResolvedValue({ unsubmitted: 5, pendingReceipt: 2, received: 8 })

      const summary = await orderService.getSubmissionSummary('u_1')

      expect(summary).toEqual({ unsubmitted: 5, pendingReceipt: 2, received: 8 })
    })
  })

  describe('updateUserOrderRemark 保存备注', () => {
    it('透传本人订单备注到数据层', async () => {
      vi.mocked(saveUserOrderRemark).mockResolvedValue(true)

      await expect(orderService.updateUserOrderRemark('u_1', 'o_1', '子任务A')).resolves.toBe(true)
      expect(saveUserOrderRemark).toHaveBeenCalledWith('u_1', 'o_1', '子任务A')
    })
  })
})
