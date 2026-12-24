import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { orderService, ALLOWED_TRANSITIONS } from '../OrderService.js'

// Mock console to keep test output clean
vi.spyOn(console, 'log').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

// Mock data module
vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readUser: vi.fn().mockResolvedValue({ teamName: '测试团队' }),
  // 订单资源分配：默认无指定团队（等价全部团队可见），不触库
  readProductTeamScopes: vi.fn().mockResolvedValue(new Map()),
  insertOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  restoreOrder: vi.fn(),
  restoreOrderStockTx: vi.fn(),
  purgeOrderTx: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateCommission: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn().mockResolvedValue(null),
  findRecentOrderForCompoundWindow: vi.fn().mockResolvedValue(null),
  findDuplicateOrder: vi.fn().mockResolvedValue(null),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn().mockResolvedValue(undefined),
  insertCommissionSnapshotTx: vi.fn().mockResolvedValue(undefined),
  completeOrderTx: vi.fn().mockResolvedValue({ ok: true, completedAt: '2026-11-21 10:00:00', tail: null, settled: false }),
  rejectOrderSettlementTx: vi.fn().mockResolvedValue({ ok: true, refundTask: null, canceledTail: false, canceledPrepay: false, refundAmountCents: 0 }),
  readMergedOrders: vi.fn().mockResolvedValue([])
}))

// Mock 数据库连接（订单创建的库存扣减 SQL + 订单/快照事务）
vi.mock('../../db.js', () => {
  const query = vi.fn().mockResolvedValue([{ affectedRows: 1 }, []])
  return {
    query,
    withTransaction: vi.fn(async (fn: (conn: { query: typeof query }) => Promise<unknown>) => fn({ query })),
  }
})

import {
  readProduct,
  readOrders,
  readOrder,
  getOrdersPaginated,
  readUser,
  insertOrder,
  readDeletedOrders,
  purgeOrderTx,
  restoreOrder,
  restoreOrderStockTx,
  applyOrderMerge,
  applyOrderReview,
  applyOrderSettlement,
  completeOrderTx,
  rejectOrderSettlementTx,
  updateOrderIfStatus,
  findPendingOrderByDedupeKey,
  findRecentOrderForCompoundWindow,
  findDuplicateOrder,
  incrementOrderMergedCount,
  readMergedOrders
} from '../../data/index.js'
import { query } from '../../db.js'

describe('OrderService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('getOrders', () => {
    it('should get orders with pagination', async () => {
      const mockData = {
        list: [{ id: 'o1', productName: '测试订单' }],
        total: 10
      }
      vi.mocked(getOrdersPaginated).mockResolvedValue(mockData)

      const result = await orderService.getOrders({ page: 1, pageSize: 20 })

      expect(result).toEqual(mockData)
      expect(getOrdersPaginated).toHaveBeenCalledWith({
        page: 1,
        pageSize: 20
      })
    })
  })

  describe('createOrder', () => {
    it('should get orders with filters', async () => {
      const mockData = { list: [], total: 0 }
      vi.mocked(getOrdersPaginated).mockResolvedValue(mockData)

      await orderService.getOrders({
        page: 2,
        pageSize: 15,
        userId: 'u1',
        managerId: 'm1',
        status: 'pending'
      })

      expect(getOrdersPaginated).toHaveBeenCalledWith({
        page: 2,
        pageSize: 15,
        userId: 'u1',
        managerId: 'm1',
        status: 'pending'
      })
    })
  })

  describe('createOrder 姓名手机号必填校验', () => {
    const mockProduct = {
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '测试产品',
      price: 9,
      stock: undefined
    }
    const baseOrder = { productId: 'p1', userId: 'u1' }

    beforeEach(() => {
      vi.mocked(readProduct).mockResolvedValue(mockProduct as never)
    })

    it('缺少姓名时拒绝创建，且不扣减库存', async () => {
      await expect(
        orderService.createOrder({ ...baseOrder, userName: '  ', userPhone: '13400005565' })
      ).rejects.toThrow('请填写姓名')
      expect(query).not.toHaveBeenCalled()
      expect(insertOrder).not.toHaveBeenCalled()
    })

    it('手机号缺失或格式错误时拒绝创建', async () => {
      await expect(
        orderService.createOrder({ ...baseOrder, userName: '张三', userPhone: '' })
      ).rejects.toThrow('请填写正确的手机号')
      await expect(
        orderService.createOrder({ ...baseOrder, userName: '张三', userPhone: '12345' })
      ).rejects.toThrow('请填写正确的手机号')
      expect(insertOrder).not.toHaveBeenCalled()
    })

    it('姓名手机号合法时正常创建，入库值为去除首尾空格的客户信息', async () => {
      vi.mocked(readUser).mockResolvedValue({ teamName: '测试团队' } as never)
      await orderService.createOrder({
        ...baseOrder,
        userName: '  张三  ',
        userPhone: ' 13400005565 '
      })
      expect(insertOrder).toHaveBeenCalledWith(
        expect.objectContaining({ userName: '张三', userPhone: '13400005565', userId: 'u1' }),
        expect.anything()
      )
    })
  })

  describe('待审核重复单自动合并去重', () => {
    const mockProduct = {
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '测试产品',
      price: 9,
      stock: undefined
    }
    const base = {
      productId: 'p1',
      userId: 'u1',
      userName: '张三',
      userPhone: '13400005565',
      optionLabel: '1163'
    }
    const master = {
      id: 'o_master',
      status: 'pending',
      productId: 'p1',
      userId: 'u1',
      managerId: 'm1',
      productName: '测试产品',
      optionLabel: '1163',
      userName: '张三',
      userPhone: '13400005565',
      productPrice: 9,
      mergedCount: 1
    }

    beforeEach(() => {
      vi.mocked(readProduct).mockResolvedValue(mockProduct as never)
      vi.mocked(readUser).mockResolvedValue({ teamName: '测试团队' } as never)
      vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(null)
      vi.mocked(insertOrder).mockResolvedValue(undefined)
      vi.mocked(incrementOrderMergedCount).mockResolvedValue(undefined)
    })

    it('命中同四要素待审核主记录时并入，不新增待审核单、不扣库存', async () => {
      vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(master as never)

      const result = await orderService.createOrder({ ...base })

      expect(insertOrder).toHaveBeenCalledTimes(1)
      expect(vi.mocked(insertOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({ status: 'merged', mergedIntoId: 'o_master' })
      )
      // 写入 MySQL DATETIME 的合并时间必须是 YYYY-MM-DD HH:mm:ss，不能是 ISO 8601
      expect(vi.mocked(insertOrder).mock.calls[0][0].mergedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
      expect(incrementOrderMergedCount).toHaveBeenCalledWith('o_master', expect.anything())
      expect(result.order.id).toBe('o_master')
      expect(result.order.mergedCount).toBe(2)
      expect(query).not.toHaveBeenCalled()
    })

    it('四要素不同则新建独立待审核单并写入去重键', async () => {
      const result = await orderService.createOrder({ ...base })

      expect(result.order.status).toBe('pending')
      expect(vi.mocked(insertOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({ status: 'pending' })
      )
      expect(vi.mocked(insertOrder).mock.calls[0][0].mergedIntoId).toBeUndefined()
      expect(String(vi.mocked(insertOrder).mock.calls[0][0].dedupeKey)).toMatch(/^[0-9a-f]{64}$/)
      expect(incrementOrderMergedCount).not.toHaveBeenCalled()
    })

    it('并发提交同一四要素只生成一条主记录，其余并入', async () => {
      // 用内存态模拟数据层：insertOrder 落库、findPendingOrderByDedupeKey 读取主记录
      const store: Array<Record<string, unknown>> = []
      vi.mocked(findPendingOrderByDedupeKey).mockImplementation(async (key: string) => (
        (store.find((o) => o.status === 'pending' && o.dedupeKey === key) as never) || null
      ))
      vi.mocked(insertOrder).mockImplementation(async (o) => {
        store.push(o as unknown as Record<string, unknown>)
      })
      vi.mocked(incrementOrderMergedCount).mockImplementation(async (id: string) => {
        const target = store.find((o) => o.id === id)
        if (target) target.mergedCount = Number(target.mergedCount || 0) + 1
      })

      const [first, second] = await Promise.all([
        orderService.createOrder({ ...base }),
        orderService.createOrder({ ...base }),
      ])

      expect(store.filter((o) => o.status === 'pending')).toHaveLength(1)
      expect(store.filter((o) => o.status === 'merged')).toHaveLength(1)
      expect(first.order.id).toBe(second.order.id)
    })

    it('被合并掉的订单不是待审核状态，审核会被拒绝，不会产生佣金', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o_dup', managerId: 'm1', status: 'merged' } as never)

      await expect(
        orderService.reviewOrder('o_dup', { action: 'approve', operator: { id: 'm1', role: 'manager' } })
      ).rejects.toMatchObject({ code: 400 })
      expect(applyOrderReview).not.toHaveBeenCalled()
    })
  })

  describe('回收站恢复并入（2.8）', () => {
    const deleted = {
      id: 'o_old',
      userId: 'u1',
      status: 'pending',
      isCompoundCode: false,
      productId: 'p1',
      productName: '测试产品',
      optionLabel: '1163',
      userName: '张三',
      userPhone: '13400005565',
      stockDeducted: 1,
    }

    beforeEach(() => {
      vi.mocked(readDeletedOrders).mockResolvedValue([deleted] as never)
      vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue({
        id: 'o_master',
        status: 'pending',
        productId: 'p1',
      } as never)
      vi.mocked(readProduct).mockResolvedValue({ id: 'p1', stock: 5 } as never)
    })

    it('恢复并入同四要素主单：同事务恢复+合并+计数，并归还原单库存', async () => {
      await orderService.restoreOrder('o_old', 'u1')

      expect(restoreOrder).toHaveBeenCalledWith('o_old', null, expect.anything())
      expect(applyOrderMerge).toHaveBeenCalledWith('o_old', 'o_master', expect.anything())
      expect(incrementOrderMergedCount).toHaveBeenCalledWith('o_master', expect.anything())
      expect(restoreOrderStockTx).toHaveBeenCalledWith(expect.anything(), 'p1')
    })

    it('恢复为独立待审核单时不归还库存', async () => {
      vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(null)

      await orderService.restoreOrder('o_old', 'u1')

      expect(restoreOrder).toHaveBeenCalledWith('o_old', expect.any(String))
      expect(restoreOrderStockTx).not.toHaveBeenCalled()
      expect(applyOrderMerge).not.toHaveBeenCalled()
    })
  })

  describe('复合码订单 180 秒同客户合并', () => {
    const compoundProduct = {
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '中行三方-数据',
      price: 9,
      stock: undefined,
      prepayRatio: 60,
      options: [
        {
          label: '中行三方一拖三数据单',
          compoundCode: true,
          redirectUrl: 'https://example.com/compound',
        },
      ],
    }
    const base = {
      productId: 'p1',
      userId: 'u1',
      userName: '柯紫钰',
      userPhone: '13507027621',
      optionLabel: '中行三方一拖三数据单',
    }

    beforeEach(() => {
      vi.mocked(readProduct).mockResolvedValue(compoundProduct as never)
      vi.mocked(readUser).mockResolvedValue({ teamName: '测试团队' } as never)
      vi.mocked(findRecentOrderForCompoundWindow).mockResolvedValue(null)
      vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(null)
      vi.mocked(insertOrder).mockResolvedValue(undefined)
      vi.mocked(incrementOrderMergedCount).mockResolvedValue(undefined)
    })

    it('180 秒内同客户命中时合并到已有订单，不新建待审核单、不扣库存', async () => {
      vi.mocked(findRecentOrderForCompoundWindow).mockResolvedValue({
        id: 'o_exist',
        status: 'pending',
        productId: 'p1',
        userId: 'u1',
        isCompoundCode: true,
        mergedCount: 0,
      } as never)

      const result = await orderService.createOrder({ ...base })

      expect(result.order.id).toBe('o_exist')
      expect(result.mergedByWindow).toBe(true)
      expect(insertOrder).toHaveBeenCalledTimes(1)
      expect(vi.mocked(insertOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({
          status: 'merged',
          mergedIntoId: 'o_exist',
          isCompoundCode: true,
          dedupeKey: null,
          stockDeducted: 0,
        })
      )
      expect(incrementOrderMergedCount).toHaveBeenCalledWith('o_exist', expect.anything())
      expect(query).not.toHaveBeenCalled()
      expect(findPendingOrderByDedupeKey).not.toHaveBeenCalled()
      expect(findRecentOrderForCompoundWindow).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'u1',
          productId: 'p1',
          optionLabel: '中行三方一拖三数据单',
          userName: '柯紫钰',
          userPhone: '13507027621',
          withinSeconds: 180,
        })
      )
    })

    it('窗口未命中（换了客户姓名/手机号）时独立成单', async () => {
      const result = await orderService.createOrder({
        ...base,
        userName: '李四',
        userPhone: '13900000000',
      })

      expect(result.mergedByWindow).toBeUndefined()
      expect(vi.mocked(insertOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({
          status: 'pending',
          isCompoundCode: true,
          userName: '李四',
          userPhone: '13900000000',
        })
      )
      // 复合码不写四要素去重键，避免同客户超过 180 秒的真实下一单被唯一索引误合并
      expect(vi.mocked(insertOrder).mock.calls[0][0].dedupeKey).toBeNull()
      expect(incrementOrderMergedCount).not.toHaveBeenCalled()
    })

    it('未命中窗口时新建独立订单，dedupeKey 为空且带复合码标记', async () => {
      const result = await orderService.createOrder({ ...base })

      expect(result.order.status).toBe('pending')
      expect(vi.mocked(insertOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({ status: 'pending', isCompoundCode: true })
      )
      expect(vi.mocked(insertOrder).mock.calls[0][0].dedupeKey).toBeNull()
      expect(findPendingOrderByDedupeKey).not.toHaveBeenCalled()
      expect(incrementOrderMergedCount).not.toHaveBeenCalled()
    })

    it('复合码订单按券商备注判重：不同券商备注不提示重复', async () => {
      vi.mocked(readOrder).mockResolvedValue({
        id: 'o1',
        managerId: 'm1',
        status: 'pending',
        isCompoundCode: true,
        userPhone: '13507027621',
        productId: 'p1',
        optionLabel: '中行三方一拖三数据单',
        remark: '国泰',
      } as never)
      vi.mocked(findDuplicateOrder).mockResolvedValue(null)
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      await orderService.reviewOrder('o1', { action: 'approve', operator: { id: 'm1', role: 'manager' } })

      // 选项 + 券商备注一起参与判重：同产品不同备注不会再命中
      expect(findDuplicateOrder).toHaveBeenCalledWith('13507027621', 'p1', 'o1', {
        optionLabel: '中行三方一拖三数据单',
        remark: '国泰',
      })
    })

    it('复合码订单同产品同券商备注仍提示重复，并回传选项与备注', async () => {
      vi.mocked(readOrder).mockResolvedValue({
        id: 'o1',
        managerId: 'm1',
        status: 'pending',
        isCompoundCode: true,
        userPhone: '13507027621',
        productId: 'p1',
        optionLabel: '中行三方一拖三数据单',
        remark: '国泰',
      } as never)
      vi.mocked(findDuplicateOrder).mockResolvedValue({
        id: 'o0',
        userName: '柯紫钰',
        productName: '中行三方-数据',
        optionLabel: '中行三方一拖三数据单',
        productPrice: 9,
        status: 'approved',
        createdAt: '2026-12-01 10:00:00',
        remark: '国泰',
      } as never)

      await expect(
        orderService.reviewOrder('o1', { action: 'approve', operator: { id: 'm1', role: 'manager' } })
      ).rejects.toMatchObject({
        code: 409,
        data: { conflict: { id: 'o0', optionLabel: '中行三方一拖三数据单', remark: '国泰' } },
      })
      expect(applyOrderReview).not.toHaveBeenCalled()
    })

    it('非复合码订单按产品 + 选项判重，不把备注纳入比较', async () => {
      vi.mocked(readOrder).mockResolvedValue({
        id: 'o1',
        managerId: 'm1',
        status: 'pending',
        isCompoundCode: false,
        userPhone: '13507027621',
        productId: 'p1',
        optionLabel: '光大证券',
        remark: '收单备注',
      } as never)
      vi.mocked(findDuplicateOrder).mockResolvedValue(null)
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      await orderService.reviewOrder('o1', { action: 'approve', operator: { id: 'm1', role: 'manager' } })

      expect(findDuplicateOrder).toHaveBeenCalledWith('13507027621', 'p1', 'o1', {
        optionLabel: '光大证券',
      })
    })
  })

  describe('purgeOrder 永久删除', () => {
    it('本人回收站中的订单可被物理删除', async () => {
      vi.mocked(readDeletedOrders).mockResolvedValue([
        { id: 'o1', userId: 'u1' } as never
      ])
      vi.mocked(purgeOrderTx).mockResolvedValue({ ok: true })
      await orderService.purgeOrder('o1', 'u1')
      expect(purgeOrderTx).toHaveBeenCalledWith(expect.anything(), {
        orderId: 'o1',
        referenceTables: expect.any(Array),
      })
    })

    it('订单不在本人回收站时拒绝删除', async () => {
      vi.mocked(readDeletedOrders).mockResolvedValue([])
      await expect(orderService.purgeOrder('oX', 'u1')).rejects.toThrow('订单不存在或不在回收站')
      expect(purgeOrderTx).not.toHaveBeenCalled()
    })
  })

  describe('reviewOrder / settleOrder 订单归属校验', () => {
    it('经理不能审核其他团队的订单', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm2', status: 'pending' } as never)

      await expect(
        orderService.reviewOrder('o1', { action: 'approve', operator: { id: 'm1', role: 'manager' } })
      ).rejects.toMatchObject({ code: 403 })
      expect(applyOrderReview).not.toHaveBeenCalled()
    })

    it('经理不能结算其他团队的订单', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm2', status: 'approved' } as never)

      await expect(
        orderService.settleOrder('o1', { action: 'pending_payment', operator: { id: 'm1', role: 'manager' } })
      ).rejects.toMatchObject({ code: 403 })
      expect(updateOrderIfStatus).not.toHaveBeenCalled()
    })

    it('经理可审核本团队订单，管理员不受归属限制', async () => {
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      vi.mocked(readOrder).mockResolvedValueOnce({ id: 'o1', managerId: 'm1', status: 'pending' } as never)
      await orderService.reviewOrder('o1', { action: 'approve', operator: { id: 'm1', role: 'manager' } })

      vi.mocked(readOrder).mockResolvedValueOnce({ id: 'o2', managerId: 'm2', status: 'pending' } as never)
      await orderService.reviewOrder('o2', { action: 'approve', operator: { id: 'a1', role: 'admin' } })

      expect(applyOrderReview).toHaveBeenCalledTimes(2)
    })
  })

  describe('订单状态流转表', () => {
    it('只登记四条既定流转', () => {
      expect(ALLOWED_TRANSITIONS).toEqual({
        approve: { from: 'pending', to: 'approved' },
        reject: { from: 'pending', to: 'rejected' },
        pending_payment: { from: 'approved', to: 'pending_payment' },
        paid: { from: 'pending_payment', to: 'settled' },
      })
    })
  })

  describe('reviewOrder 状态流转校验', () => {
    const admin = { id: 'a1', role: 'admin' as const }

    it('pending 可通过审核并流转为 approved', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', userId: 'u1', managerId: 'm1', status: 'pending' } as never)
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      const result = await orderService.reviewOrder('o1', { action: 'approve', operator: admin })

      expect(applyOrderReview).toHaveBeenCalledWith(
        'o1',
        expect.any(Object),
        'pending',
        'approved',
        expect.any(Object),
        undefined,
        expect.any(Function)
      )
      expect(result.status).toBe('approved')
    })

    it('归属账号不存在时审核通过但不写佣金，避免外键失败', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', userId: 'admin_1', managerId: 'm1', status: 'pending' } as never)
      vi.mocked(readUser).mockResolvedValueOnce(null)
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      const result = await orderService.reviewOrder('o1', { action: 'approve', operator: admin })

      expect(applyOrderReview).toHaveBeenCalledWith(
        'o1',
        expect.any(Object),
        'pending',
        'approved',
        undefined,
        undefined,
        expect.any(Function)
      )
      expect(result.status).toBe('approved')
    })

    it('pending 可驳回并流转为 rejected', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', userId: 'u1', managerId: 'm1', status: 'pending' } as never)
      vi.mocked(applyOrderReview).mockResolvedValue(true)

      const result = await orderService.reviewOrder('o1', { action: 'reject', reason: '无效推广', operator: admin })

      expect(applyOrderReview).toHaveBeenCalledWith(
        'o1',
        expect.any(Object),
        'pending',
        'rejected',
        undefined,
        undefined,
        expect.any(Function)
      )
      expect(result.status).toBe('rejected')
    })

    it('审核通过时在同一事务内触发生成尾款', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'pending' } as never)
      vi.mocked(applyOrderReview).mockImplementation(
        async (_id, _fields, _from, _to, _commission, _stock, effect) => {
          const conn = { query: vi.fn() }
          await effect?.(conn as never)
          return true
        }
      )

      await orderService.reviewOrder('o1', { action: 'approve', operator: admin })

      expect(completeOrderTx).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ orderId: 'o1', adminId: 'a1', operatorRole: 'admin' })
      )
    })

    it('审核驳回时在同一事务内生成预付款应退款', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'pending' } as never)
      vi.mocked(applyOrderReview).mockImplementation(
        async (_id, _fields, _from, _to, _commission, _stock, effect) => {
          const conn = { query: vi.fn() }
          await effect?.(conn as never)
          return true
        }
      )

      await orderService.reviewOrder('o1', { action: 'reject', reason: '无效推广', operator: admin })

      expect(rejectOrderSettlementTx).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ orderId: 'o1', reason: '无效推广', adminId: 'a1' })
      )
    })

    it('已审核订单再次审核被拒绝（400）', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'approved' } as never)

      await expect(
        orderService.reviewOrder('o1', { action: 'approve', operator: admin })
      ).rejects.toMatchObject({ code: 400, message: '该订单已审核' })
      expect(applyOrderReview).not.toHaveBeenCalled()
    })

    it('已驳回订单不能再次审核（400）', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'rejected' } as never)

      await expect(
        orderService.reviewOrder('o1', { action: 'reject', operator: admin })
      ).rejects.toMatchObject({ code: 400, message: '该订单已审核' })
      expect(applyOrderReview).not.toHaveBeenCalled()
    })
  })

  describe('settleOrder 状态流转校验', () => {
    const admin = { id: 'a1', role: 'admin' as const }

    it('approved 可加入待付款并流转为 pending_payment', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'approved' } as never)
      vi.mocked(updateOrderIfStatus).mockResolvedValue(true)

      const result = await orderService.settleOrder('o1', { action: 'pending_payment', operator: admin })

      expect(updateOrderIfStatus).toHaveBeenCalledWith(
        'o1',
        expect.objectContaining({ status: 'pending_payment' }),
        'approved'
      )
      expect(result.status).toBe('pending_payment')
    })

    it('pending_payment 可确认结算并流转为 settled', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'pending_payment' } as never)
      vi.mocked(applyOrderSettlement).mockResolvedValue(true)

      const result = await orderService.settleOrder('o1', { action: 'paid', operator: admin })

      expect(applyOrderSettlement).toHaveBeenCalled()
      expect(result.status).toBe('settled')
    })

    it('pending 不能直接加入待付款（400）', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'pending' } as never)

      await expect(
        orderService.settleOrder('o1', { action: 'pending_payment', operator: admin })
      ).rejects.toMatchObject({ code: 400, message: '仅已通过的订单可添加到待付款' })
      expect(updateOrderIfStatus).not.toHaveBeenCalled()
    })

    it('approved 不能直接确认结算（400）', async () => {
      vi.mocked(readOrder).mockResolvedValue({ id: 'o1', managerId: 'm1', status: 'approved' } as never)

      await expect(
        orderService.settleOrder('o1', { action: 'paid', operator: admin })
      ).rejects.toMatchObject({ code: 400, message: '仅待付款的订单可确认结算' })
      expect(applyOrderSettlement).not.toHaveBeenCalled()
    })
  })

  describe('getMergedOrders 合并底账与权限边界', () => {
    const master = {
      id: 'o_master',
      managerId: 'm_own',
      userId: 'u_own',
      employeeId: 'e_own',
      status: 'pending',
      productName: '测试产品',
      optionLabel: '套餐A',
      userName: '张三',
      userPhone: '13800000000',
      createdAt: '2026-11-14 09:00:00',
    }

    beforeEach(() => {
      vi.mocked(readOrder).mockResolvedValue(master as never)
      vi.mocked(readMergedOrders).mockResolvedValue([
        {
          id: 'o_dup_1',
          productName: '测试产品',
          optionLabel: '套餐A',
          userName: '张三',
          userPhone: '13800000000',
          status: 'merged',
          employeeId: 'e_own',
          createdAt: '2026-11-14 10:00:00',
          mergedAt: '2026-11-14 10:05:00',
          commissionAmount: '12.30',
        },
        {
          id: 'o_dup_2',
          productName: '测试产品',
          optionLabel: null,
          userName: '张三',
          userPhone: '13800000000',
          status: 'merged',
          employeeId: null,
          createdAt: '2026-11-14 10:01:00',
          mergedAt: null,
          commissionAmount: null,
        },
      ] as never)
    })

    it('主记录置顶且字段完整，其后是被合并记录（来源、原状态、佣金与合并时间）', async () => {
      const result = await orderService.getMergedOrders('o_master', { id: 'a_1', role: 'admin' })

      expect(result.masterOrderId).toBe('o_master')
      expect(result.mergedCount).toBe(2)
      expect(result.totalCount).toBe(3)
      expect(result.list).toHaveLength(3)
      expect(result.list[0]).toMatchObject({
        id: 'o_master',
        role: 'master',
        source: 'manager',
        originalStatus: 'pending',
        productName: '测试产品',
        optionLabel: '套餐A',
        userName: '张三',
        userPhone: '13800000000',
        createdAt: '2026-11-14 09:00:00',
        commissionAmount: null,
      })
      // 主记录未被合并，合并时间必须为空，由前端显示「未合并」
      expect(result.list[0].mergedAt).toBeUndefined()

      expect(result.list[1]).toMatchObject({
        id: 'o_dup_1',
        role: 'merged',
        source: 'manager',
        originalStatus: 'pending',
        productName: '测试产品',
        optionLabel: '套餐A',
        userName: '张三',
        userPhone: '13800000000',
        commissionAmount: 12.3,
        mergedAt: '2026-11-14 10:05:00',
      })
      expect(result.list[2]).toMatchObject({ id: 'o_dup_2', role: 'merged', source: 'user', commissionAmount: null })
      expect(result.list[2].mergedAt).toBeUndefined()
    })

    it('管理员可查任意主记录', async () => {
      const result = await orderService.getMergedOrders('o_master', { id: 'a_other', role: 'admin' })
      expect(result.list).toHaveLength(3)
    })

    it('经理只能查本团队主记录，其他经理 404 且不查询明细', async () => {
      await expect(
        orderService.getMergedOrders('o_master', { id: 'm_other', role: 'manager' })
      ).rejects.toMatchObject({ code: 404, statusCode: 404, message: '订单不存在' })
      expect(readMergedOrders).not.toHaveBeenCalled()

      await expect(
        orderService.getMergedOrders('o_master', { id: 'm_own', role: 'manager' })
      ).resolves.toMatchObject({ mergedCount: 2, totalCount: 3 })
    })

    it('用户只能查本人订单，其他用户 404', async () => {
      await expect(
        orderService.getMergedOrders('o_master', { id: 'u_other', role: 'user' })
      ).rejects.toMatchObject({ code: 404, statusCode: 404 })
      expect(readMergedOrders).not.toHaveBeenCalled()

      await expect(
        orderService.getMergedOrders('o_master', { id: 'u_own', role: 'user' })
      ).resolves.toMatchObject({ mergedCount: 2, totalCount: 3 })
    })

    it('主记录不存在或本身已被合并时返回 404', async () => {
      vi.mocked(readOrder).mockResolvedValue(null)
      await expect(
        orderService.getMergedOrders('o_missing', { id: 'a_1', role: 'admin' })
      ).rejects.toMatchObject({ code: 404, statusCode: 404 })

      vi.mocked(readOrder).mockResolvedValue({ ...master, status: 'merged' } as never)
      await expect(
        orderService.getMergedOrders('o_master', { id: 'a_1', role: 'admin' })
      ).rejects.toMatchObject({ code: 404, statusCode: 404 })
      expect(readMergedOrders).not.toHaveBeenCalled()
    })

    it('无合并子项时仍返回主记录而不是空列表', async () => {
      vi.mocked(readMergedOrders).mockResolvedValue([])

      const result = await orderService.getMergedOrders('o_master', { id: 'a_1', role: 'admin' })

      expect(result).toMatchObject({ masterOrderId: 'o_master', mergedCount: 0, totalCount: 1 })
      expect(result.list).toHaveLength(1)
      expect(result.list[0]).toMatchObject({ id: 'o_master', role: 'master' })
      expect(result.list[0].mergedAt).toBeUndefined()
    })
  })
})
