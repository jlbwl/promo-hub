/**
 * 订单资源分配的下单兜底：产品未对下单人所属团队开放时禁止做单。
 * 列表/详情已过滤，这里拦住直接调接口或分享链接直达的越权做单。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { orderService } from '../OrderService.js'

const dataMocks = vi.hoisted(() => ({
  readProductTeamScopes: vi.fn(),
}))

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(),
  readDeletedOrders: vi.fn(),
  getOrdersPaginated: vi.fn(),
  readUser: vi.fn().mockResolvedValue({ teamName: '团队A' }),
  insertOrder: vi.fn(),
  purgeOrder: vi.fn(),
  readProduct: vi.fn(),
  readCommissionByOrderId: vi.fn(),
  updateCommission: vi.fn(),
  applyOrderReview: vi.fn(),
  applyOrderSettlement: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  findPendingOrderByDedupeKey: vi.fn().mockResolvedValue(null),
  findRecentOrderForCompoundWindow: vi.fn().mockResolvedValue(null),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn().mockResolvedValue(undefined),
  insertCommissionSnapshotTx: vi.fn().mockResolvedValue(undefined),
  readProductTeamScopes: dataMocks.readProductTeamScopes,
}))

vi.mock('../../db.js', () => {
  const query = vi.fn().mockResolvedValue([{ affectedRows: 1 }, []])
  return {
    query,
    withTransaction: vi.fn(async (fn: (conn: { query: typeof query }) => Promise<unknown>) => fn({ query })),
  }
})

import { readProduct, insertOrder } from '../../data/index.js'

const baseProduct = {
  id: 'p1',
  status: 'published',
  managerId: 'm1',
  title: '指定团队产品',
  price: 99,
  stock: 10,
  options: [{ label: '默认', limit: '', redirectUrl: 'https://example.com' }],
}

const baseOrder = {
  productId: 'p1',
  userId: 'u1',
  userName: '张三',
  userPhone: '13400005565',
  optionLabel: '默认',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('OrderService 订单资源分配兜底', () => {
  it('产品只对指定团队开放且下单人团队未命中时拒绝下单', async () => {
    vi.mocked(readProduct).mockResolvedValue(baseProduct as never)
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([['p1', { mode: 'specified', teams: [{ teamKey: '团队b', teamName: '团队B' }] }]])
    )

    await expect(orderService.createOrder(baseOrder)).rejects.toThrow('该产品暂未对您的团队开放')
    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('命中所属团队时正常进入下单流程', async () => {
    vi.mocked(readProduct).mockResolvedValue(baseProduct as never)
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([['p1', { mode: 'specified', teams: [{ teamKey: '团队a', teamName: '团队A' }] }]])
    )

    // 通过可见性校验后继续走下单（后续库存/落库由其它单测覆盖，这里只断言未被拦截）
    await orderService.createOrder(baseOrder).catch(() => undefined)
    expect(insertOrder).toHaveBeenCalled()
  })

  it('全部团队可见（默认）时不拦截', async () => {
    vi.mocked(readProduct).mockResolvedValue(baseProduct as never)
    dataMocks.readProductTeamScopes.mockResolvedValue(
      new Map([['p1', { mode: 'all', teams: [] }]])
    )

    await orderService.createOrder(baseOrder).catch(() => undefined)
    expect(insertOrder).toHaveBeenCalled()
  })
})
