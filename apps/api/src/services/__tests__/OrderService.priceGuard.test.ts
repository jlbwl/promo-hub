import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { AppError } from '@promo/shared'
import { orderService } from '../OrderService.js'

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
  purgeOrder: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateCommission: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn().mockResolvedValue(null),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn().mockResolvedValue(undefined),
  insertCommissionSnapshotTx: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../db.js', () => {
  const query = vi.fn().mockResolvedValue([{ affectedRows: 1 }, []])
  return {
    query,
    withTransaction: vi.fn(async (fn: (conn: { query: typeof query }) => Promise<unknown>) => fn({ query })),
  }
})

import { readProduct, insertOrder, insertCommissionSnapshotTx } from '../../data/index.js'
import { query } from '../../db.js'

const mockProduct = {
  id: 'p1',
  status: 'published',
  managerId: 'm1',
  title: '测试产品',
  price: 199,
  stock: 10,
}

const baseOrder = {
  productId: 'p1',
  userId: 'u1',
  userName: '张三',
  userPhone: '13400005565',
}

describe('OrderService 价格一致性校验', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readProduct).mockResolvedValue(mockProduct as never)
    vi.mocked(query).mockResolvedValue([{ affectedRows: 1 }, []] as never)
  })

  it('前端价格与服务端不一致时拒绝下单，不扣库存也不写订单', async () => {
    await expect(
      orderService.createOrder({ ...baseOrder, expectedPrice: 0.01 })
    ).rejects.toThrow('价格已变动')

    expect(query).not.toHaveBeenCalled()
    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('拒绝时返回 409 与变动产品信息，供前端提示刷新', async () => {
    const error = await orderService
      .createOrder({ ...baseOrder, expectedPrice: 0.01 })
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(AppError)
    const appError = error as AppError
    expect(appError.statusCode).toBe(409)
    expect(appError.message).toBe('价格已变动，请刷新后重试')
    expect(appError.details).toMatchObject({
      reason: 'PRICE_CHANGED',
      productId: 'p1',
      currentPrice: 199,
    })
  })

  it('访客下单（无登录归属、仅有分享归因）同样受价格校验约束', async () => {
    await expect(
      orderService.createOrder({
        productId: 'p1',
        userId: 'share_owner',
        sharerId: 'share_owner',
        userName: '张三',
        userPhone: '13400005565',
        expectedPrice: 0.01,
      })
    ).rejects.toThrow('价格已变动')

    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('前端价格与服务端一致时正常下单，入库单价取服务端价格', async () => {
    await orderService.createOrder({ ...baseOrder, expectedPrice: 199 })

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 199, productName: '测试产品' }),
      expect.anything()
    )
  })

  it('金额为小数时按现有浮点约定比对，允许等值浮点误差', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, price: 9.9 } as never)

    await orderService.createOrder({ ...baseOrder, expectedPrice: 9.9 })

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 9.9 }),
      expect.anything()
    )
  })

  it('不传前端价格时保持原有行为：不比对、按服务端价格入库', async () => {
    await orderService.createOrder(baseOrder)

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 199 }),
      expect.anything()
    )
  })

  it('stock=0 表示售罄：拒绝下单，不扣库存也不写订单', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, stock: 0 } as never)

    await expect(
      orderService.createOrder({ ...baseOrder, expectedPrice: 199 })
    ).rejects.toThrow('商品已售罄')

    expect(query).not.toHaveBeenCalled()
    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('stock=-1 表示不限量：不扣库存也能下单，并标记 stockDeducted=0', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, stock: -1 } as never)

    await orderService.createOrder({ ...baseOrder, expectedPrice: 199 })

    expect(query).not.toHaveBeenCalled()
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 199, stockDeducted: 0 }),
      expect.anything()
    )
  })

  it('stock=null 兼容为不限量：不扣库存也能下单', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, stock: null } as never)

    await orderService.createOrder({ ...baseOrder, expectedPrice: 199 })

    expect(query).not.toHaveBeenCalled()
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ stockDeducted: 0 }),
      expect.anything()
    )
  })

  it('限量商品下单扣减 1 件，并标记 stockDeducted=1', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, stock: 1 } as never)
    vi.mocked(query).mockResolvedValue([{ affectedRows: 1 }, []] as never)

    const result = await orderService.createOrder({ ...baseOrder, expectedPrice: 199 })

    expect(result.remainingStock).toBe(0)
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ stockDeducted: 1 }),
      expect.anything()
    )
  })

  it('并发抢最后一件：条件更新影响 0 行时拒绝下单，不写订单', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...mockProduct, stock: 1 } as never)
    vi.mocked(query).mockResolvedValue([{ affectedRows: 0 }, []] as never)

    await expect(
      orderService.createOrder({ ...baseOrder, expectedPrice: 199 })
    ).rejects.toThrow('库存不足')

    expect(insertOrder).not.toHaveBeenCalled()
  })
})

