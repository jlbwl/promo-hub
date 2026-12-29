import { describe, it, expect, vi, beforeEach } from 'vitest'
import { orderService } from '../OrderService.js'

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readUser: vi.fn().mockResolvedValue({ teamName: '测试团队' }),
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

const baseOrder = {
  productId: 'p1',
  userId: 'u1',
  userName: '张三',
  userPhone: '13400005565',
}

describe('OrderService 渠道价 / 放单价 双价落库', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(query).mockResolvedValue([{ affectedRows: 1 }, []] as never)
  })

  it('产品带渠道价：订单固化渠道价，快照同时落放单价（佣金基数）与渠道价', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '双价产品',
      price: 10,
      channelPrice: 12,
      stock: -1,
      prepayRatio: 30,
    } as never)

    await orderService.createOrder(baseOrder)

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 10, channelPrice: 12 }),
      expect.anything()
    )
    expect(insertCommissionSnapshotTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productPriceCents: 1000, channelPriceCents: 1200 })
    )
    const snapshot = vi.mocked(insertCommissionSnapshotTx).mock.calls[0][1] as {
      prepayAmountCents: number
      tailAmountCents: number
    }
    // 预付 + 尾款 = 放单价，渠道价不参与佣金拆分
    expect(snapshot.prepayAmountCents).toBe(300)
    expect(snapshot.tailAmountCents).toBe(700)
  })

  it('历史产品没有渠道价：订单与快照按放单价兜底，差价 0', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '历史产品',
      price: 19.9,
      stock: -1,
    } as never)

    await orderService.createOrder(baseOrder)

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ productPrice: 19.9, channelPrice: 19.9 }),
      expect.anything()
    )
    expect(insertCommissionSnapshotTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ productPriceCents: 1990, channelPriceCents: 1990 })
    )
  })

  it('渠道价低于放单价的脏数据：按放单价兜底，不产生负差价', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      id: 'p1',
      status: 'published',
      managerId: 'm1',
      title: '脏数据产品',
      price: 50,
      channelPrice: 40,
      stock: -1,
    } as never)

    await orderService.createOrder(baseOrder)

    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ channelPrice: 50 }),
      expect.anything()
    )
    expect(insertCommissionSnapshotTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ channelPriceCents: 5000 })
    )
  })
})
