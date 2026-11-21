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
  insertCommissionSnapshotTx: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../db.js', () => {
  const query = vi.fn()
  return {
    query,
    withTransaction: vi.fn(async (fn: (conn: { query: typeof query }) => Promise<unknown>) => fn({ query })),
  }
})

import { readOrder, readProduct, applyOrderReview } from '../../data/index.js'

const pendingOrder = {
  id: 'o1',
  productId: 'p1',
  userId: 'u1',
  managerId: 'm1',
  userName: '张三',
  userPhone: '13400005565',
  status: 'pending',
  productPrice: 199,
  stockDeducted: null as number | null,
}

describe('OrderService 库存回补', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readOrder).mockResolvedValue({ ...pendingOrder } as never)
    vi.mocked(readProduct).mockResolvedValue({ id: 'p1', stock: 5 } as never)
    vi.mocked(applyOrderReview).mockResolvedValue(true)
  })

  it('stockDeducted=1：即使当前库存已为 0（卖完最后一件）也回补', async () => {
    vi.mocked(readOrder).mockResolvedValue({ ...pendingOrder, stockDeducted: 1 } as never)
    vi.mocked(readProduct).mockResolvedValue({ id: 'p1', stock: 0 } as never)

    await orderService.reviewOrder('o1', { action: 'reject', reason: '无效' })

    expect(applyOrderReview).toHaveBeenCalledWith(
      'o1',
      expect.any(Object),
      'pending',
      'rejected',
      undefined,
      'p1',
      expect.any(Function)
    )
  })

  it('stockDeducted=0：从未扣减库存（不限量/合并单），不回补', async () => {
    vi.mocked(readOrder).mockResolvedValue({ ...pendingOrder, stockDeducted: 0 } as never)

    await orderService.reviewOrder('o1', { action: 'reject', reason: '无效' })

    expect(applyOrderReview).toHaveBeenCalledWith(
      'o1',
      expect.any(Object),
      'pending',
      'rejected',
      undefined,
      undefined,
      expect.any(Function)
    )
  })

  it('历史订单（NULL）+ 限量商品：兼容回补，避免最后一件丢失', async () => {
    vi.mocked(readProduct).mockResolvedValue({ id: 'p1', stock: 0 } as never)

    await orderService.reviewOrder('o1', { action: 'reject', reason: '无效' })

    expect(applyOrderReview).toHaveBeenCalledWith(
      'o1',
      expect.any(Object),
      'pending',
      'rejected',
      undefined,
      'p1',
      expect.any(Function)
    )
  })

  it('历史订单（NULL）+ 不限量商品：不回补，避免 -1 漂移成 0', async () => {
    vi.mocked(readProduct).mockResolvedValue({ id: 'p1', stock: -1 } as never)

    await orderService.reviewOrder('o1', { action: 'reject', reason: '无效' })

    expect(applyOrderReview).toHaveBeenCalledWith(
      'o1',
      expect.any(Object),
      'pending',
      'rejected',
      undefined,
      undefined,
      expect.any(Function)
    )
  })
})
