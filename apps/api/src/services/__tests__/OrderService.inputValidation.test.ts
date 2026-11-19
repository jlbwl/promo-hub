import { describe, it, expect, vi, beforeEach } from 'vitest'
import { orderService } from '../OrderService.js'

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  readProduct: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readEmployeeById: vi.fn(),
  readUser: vi.fn(),
  insertOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  purgeOrder: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateCommission: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn(),
  findDuplicateOrder: vi.fn().mockResolvedValue(null),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn(),
  updateOrder: vi.fn(),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
}))

import { readOrder, updateOrder } from '../../data/index.js'

const pendingOrder = {
  id: 'o1',
  productId: 'p1',
  userId: 'u1',
  managerId: 'm1',
  userName: '张三',
  userPhone: '13400005565',
  status: 'pending',
  productPrice: 199,
}

describe('OrderService 对账字段校验（P3-2）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readOrder).mockResolvedValue(pendingOrder as never)
  })

  describe('submitFundAccount', () => {
    it('超长资金账号被拒绝，不写库', async () => {
      await expect(orderService.submitFundAccount('o1', 'u1', 'a'.repeat(65))).rejects.toThrow(
        '资金账号不能超过 64 个字符'
      )
      expect(updateOrder).not.toHaveBeenCalled()
    })

    it('包含控制字符的资金账号被拒绝', async () => {
      await expect(orderService.submitFundAccount('o1', 'u1', 'wx\u0000_1')).rejects.toThrow(
        '资金账号包含非法字符'
      )
      expect(updateOrder).not.toHaveBeenCalled()
    })

    it('合法资金账号 trim 后写库', async () => {
      await orderService.submitFundAccount('o1', 'u1', '  wx_123456  ')

      expect(updateOrder).toHaveBeenCalledWith('o1', { fundAccount: 'wx_123456' })
    })
  })

  describe('updateOrderTeamName', () => {
    it('超长团队名称被拒绝，不写库', async () => {
      await expect(orderService.updateOrderTeamName('o1', 'a'.repeat(201))).rejects.toThrow(
        '团队名称不能超过 200 个字符'
      )
      expect(updateOrder).not.toHaveBeenCalled()
    })

    it('包含控制字符的团队名称被拒绝', async () => {
      await expect(orderService.updateOrderTeamName('o1', '团队\n名称')).rejects.toThrow(
        '团队名称包含非法字符'
      )
      expect(updateOrder).not.toHaveBeenCalled()
    })

    it('允许清空团队名称（写入空字符串）', async () => {
      await orderService.updateOrderTeamName('o1', '   ')

      expect(updateOrder).toHaveBeenCalledWith('o1', { teamName: '' })
    })
  })
})
