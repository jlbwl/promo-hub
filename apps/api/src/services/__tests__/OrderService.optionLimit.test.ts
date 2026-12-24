import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError, ErrorCode } from '@promo/shared'
import type { OrderRow } from '../../data-memory.js'
import { orderService } from '../OrderService.js'

type StoreOrder = Partial<OrderRow> & {
  id: string
  productId: string
  optionLabel: string
  status: string
  deleted?: number
}

const dbState = vi.hoisted(() => ({
  store: [] as StoreOrder[],
  options: [] as Array<{ label: string; limit?: string }>,
  txQueue: Promise.resolve() as Promise<unknown>,
}))

const txQuery = vi.hoisted(() =>
  vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('SELECT options FROM products')) {
      return [[{ options: JSON.stringify(dbState.options) }], []]
    }
    if (sql.includes('COUNT(1) AS count FROM orders')) {
      const [productId, optionLabel, ...statuses] = params as string[]
      const count = dbState.store.filter(
        (order) =>
          order.productId === productId &&
          order.optionLabel === optionLabel &&
          (order.deleted ?? 0) === 0 &&
          statuses.includes(order.status)
      ).length
      return [[{ count }], []]
    }
    if (sql.includes('UPDATE products SET stock')) {
      return [[{ affectedRows: 1 }], []]
    }
    return [[], []]
  })
)

vi.mock('../../data/index.js', () => ({
  readProducts: vi.fn(),
  readOrders: vi.fn(),
  readOrder: vi.fn(async (id: string) => dbState.store.find((order) => order.id === id) || null),
  readDeletedOrders: vi.fn(async () => dbState.store.filter((order) => order.deleted === 1)),
  readUser: vi.fn().mockResolvedValue({ teamName: '测试团队' }),
  // 订单资源分配：默认无指定团队（等价全部团队可见），不触库
  readProductTeamScopes: vi.fn().mockResolvedValue(new Map()),
  readProduct: vi.fn(),
  insertOrder: vi.fn(async (order: StoreOrder) => {
    dbState.store.push(order)
  }),
  insertCommissionSnapshotTx: vi.fn().mockResolvedValue(undefined),
  findPendingOrderByDedupeKey: vi.fn().mockResolvedValue(null),
  findRecentOrderForCompoundWindow: vi.fn().mockResolvedValue(null),
  findDuplicateOrder: vi.fn().mockResolvedValue(null),
  incrementOrderMergedCount: vi.fn(),
  applyOrderMerge: vi.fn(),
  applyOrderReview: vi.fn(),
  rejectOrderSettlementTx: vi.fn().mockResolvedValue({ ok: true }),
  getOrdersPaginated: vi.fn(),
  updateOrderIfStatus: vi.fn(),
  restoreOrder: vi.fn(),
  restoreOrderStockTx: vi.fn(),
  purgeOrderTx: vi.fn(),
  completeOrderTx: vi.fn(),
  readCommissionByOrderId: vi.fn().mockResolvedValue(null),
  readMergedOrders: vi.fn().mockResolvedValue([]),
}))

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  withTransaction: vi.fn(async (fn: (conn: { query: typeof txQuery }) => Promise<unknown>) => {
    // 模拟数据库行锁：同一事务队列串行执行，保证“查已用量 + 插入”不会交叉
    const run = dbState.txQueue.then(() => fn({ query: txQuery }))
    dbState.txQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }),
}))

import {
  readProduct,
  insertOrder,
  findPendingOrderByDedupeKey,
  applyOrderReview,
} from '../../data/index.js'

const baseProduct = {
  id: 'p1',
  status: 'published',
  managerId: 'm1',
  title: '选项限量产品',
  price: 10,
  stock: -1,
  options: [{ label: '选项A', limit: '1', redirectUrl: 'https://example.com/task-a' }],
}

const baseOrderInput = {
  productId: 'p1',
  userId: 'u1',
  userName: '张三',
  userPhone: '13800138000',
  optionLabel: '选项A',
}

const pendingOrder = (overrides: Partial<StoreOrder> = {}): StoreOrder => ({
  id: 'o_existing',
  productId: 'p1',
  userId: 'u0',
  managerId: 'm1',
  productName: '选项限量产品',
  productPrice: 10,
  optionLabel: '选项A',
  userName: '老客户',
  userPhone: '13900139000',
  teamName: '',
  status: 'pending',
  deleted: 0,
  stockDeducted: 0,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  dbState.store = []
  dbState.options = baseProduct.options
  dbState.txQueue = Promise.resolve()
  vi.mocked(readProduct).mockResolvedValue(baseProduct as never)
  vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(null)
})

afterEach(() => {
  dbState.store = []
})

describe('OrderService 选项限量', () => {
  it('同选项已有 1 单时，第 2 单返回 409 且不建单、不扣库存', async () => {
    dbState.store = [pendingOrder()]

    const error = await orderService
      .createOrder({ ...baseOrderInput, userName: '李四', userPhone: '13700137000' })
      .catch((err: unknown) => err)

    expect(error).toBeInstanceOf(AppError)
    const appError = error as AppError
    expect(appError.statusCode).toBe(409)
    expect(appError.code).toBe(ErrorCode.OPTION_LIMIT_REACHED)
    expect(appError.message).toContain('限 1 单')
    expect(insertOrder).not.toHaveBeenCalled()
    expect(
      vi.mocked(txQuery).mock.calls.some(([sql]) => String(sql).includes('UPDATE products SET stock'))
    ).toBe(false)
  })

  it('并发下单时同一选项最多只成功 1 单', async () => {
    const results = await Promise.allSettled([
      orderService.createOrder({ ...baseOrderInput, userName: '客户A', userPhone: '13700137001' }),
      orderService.createOrder({ ...baseOrderInput, userName: '客户B', userPhone: '13700137002' }),
    ])

    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AppError)
    expect(
      dbState.store.filter(
        (order) => order.productId === 'p1' && order.optionLabel === '选项A' && order.status === 'pending'
      )
    ).toHaveLength(1)
  })

  it('驳回释放额度后可以再次下单', async () => {
    dbState.store = [pendingOrder({ id: 'o_reject' })]
    vi.mocked(applyOrderReview).mockImplementation(
      async (orderId: string, _fields, _from, nextStatus) => {
        const order = dbState.store.find((item) => item.id === orderId)
        if (order) order.status = nextStatus
        return true
      }
    )

    await orderService.reviewOrder('o_reject', {
      action: 'reject',
      reason: '推广无效',
      operator: { id: 'm1', role: 'manager' },
    })

    const result = await orderService.createOrder({
      ...baseOrderInput,
      userName: '新客户',
      userPhone: '13700137003',
    })

    expect(result.order.status).toBe('pending')
    expect(dbState.store).toHaveLength(2)
    expect(dbState.store.filter((order) => order.status === 'pending')).toHaveLength(1)
    expect(dbState.store.filter((order) => order.status === 'rejected')).toHaveLength(1)
  })

  it('合并单不占用额度：命中四要素待审核主记录时直接合并，不查询额度', async () => {
    const master = pendingOrder({ id: 'o_master' })
    dbState.store = [master]
    vi.mocked(findPendingOrderByDedupeKey).mockResolvedValue(master as never)

    const result = await orderService.createOrder({
      ...baseOrderInput,
      userName: master.userName,
      userPhone: master.userPhone,
    })

    expect(result.order.id).toBe('o_master')
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'merged', mergedIntoId: 'o_master' }),
      expect.anything()
    )
    expect(
      vi.mocked(txQuery).mock.calls.some(([sql]) => String(sql).includes('FOR UPDATE'))
    ).toBe(false)
  })

  it('产品有选项时，空选项或伪造选项直接拒绝', async () => {
    await expect(
      orderService.createOrder({ ...baseOrderInput, optionLabel: '' })
    ).rejects.toThrow('请选择产品选项')
    await expect(
      orderService.createOrder({ ...baseOrderInput, optionLabel: '不存在的选项' })
    ).rejects.toThrow('产品选项不存在')

    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('limit 为空表示不限量，已有订单仍可继续做单', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '选项A', limit: '', redirectUrl: 'https://example.com/task-a' }],
    } as never)
    dbState.options = [{ label: '选项A', limit: '', redirectUrl: 'https://example.com/task-a' }]
    dbState.store = [pendingOrder()]

    const result = await orderService.createOrder({
      ...baseOrderInput,
      userName: '新客户',
      userPhone: '13700137004',
    })

    expect(result.order.status).toBe('pending')
  })
})
