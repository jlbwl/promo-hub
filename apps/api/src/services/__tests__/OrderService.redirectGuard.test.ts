/**
 * 选项「提交后跳转」为空时的落库前拦截：
 * 拒绝返回独立错误码，且不扣库存、不写订单、不写佣金快照（佣金列表/交单中心都不会出现该条记录）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError, ErrorCode } from '@promo/shared'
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
  findRecentOrderForCompoundWindow: vi.fn().mockResolvedValue(null),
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

const baseProduct = {
  id: 'p1',
  status: 'published',
  managerId: 'm1',
  title: '上架中产品',
  price: 99,
  stock: 10,
}

const baseOrder = {
  productId: 'p1',
  userId: 'u1',
  userName: '张三',
  userPhone: '13400005565',
  optionLabel: '默认',
}

describe('OrderService 选项跳转地址未配置', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(query).mockResolvedValue([{ affectedRows: 1 }, []] as never)
  })

  it('选项没有「提交后跳转」时拒绝下单，返回独立错误码且不产生任何落库', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: '' }],
    } as never)

    const error = await orderService.createOrder(baseOrder).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(AppError)
    const appError = error as AppError
    expect(appError.code).toBe(ErrorCode.PRODUCT_REDIRECT_PENDING)
    expect(appError.statusCode).toBe(409)
    expect(appError.message).toBe('产品经理正在上架产品，请稍后再试')
    expect(appError.details).toMatchObject({ reason: 'PRODUCT_REDIRECT_PENDING', optionLabel: '默认' })

    // 订单表无新增、佣金快照未写（佣金列表与交单中心都不会出现该条记录）、库存未扣减
    expect(insertOrder).not.toHaveBeenCalled()
    expect(insertCommissionSnapshotTx).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('请求体自带 redirectUrl 不能绕过：一律以产品选项配置为准', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: '  `  ' }],
    } as never)

    await expect(
      orderService.createOrder({ ...baseOrder, redirectUrl: 'https://example.com/forged' })
    ).rejects.toThrow('产品经理正在上架产品，请稍后再试')

    expect(insertOrder).not.toHaveBeenCalled()
  })

  it('同一幂等键连点/重试每次都命中校验，不会被幂等结果缓存绕过', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: '' }],
    } as never)
    const data = { ...baseOrder, idempotencyKey: 'key-redirect-pending' }

    await expect(orderService.createOrder(data)).rejects.toThrow('产品经理正在上架产品，请稍后再试')
    await expect(orderService.createOrder(data)).rejects.toThrow('产品经理正在上架产品，请稍后再试')

    expect(insertOrder).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('补全跳转地址后，同一幂等键可以正常做单（失败结果未被缓存）', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: '' }],
    } as never)
    const data = { ...baseOrder, idempotencyKey: 'key-redirect-filled' }
    await expect(orderService.createOrder(data)).rejects.toThrow('产品经理正在上架产品')

    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: 'https://example.com/task' }],
    } as never)

    const result = await orderService.createOrder({
      ...data,
      redirectUrl: 'https://example.com/task',
    })

    expect(result.order.id).toBeTruthy()
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ optionLabel: '默认', redirectUrl: 'https://example.com/task' }),
      expect.anything()
    )
  })

  it('正常产品（选项已配置跳转地址）不受影响', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: 'https://example.com/task' }],
    } as never)

    const result = await orderService.createOrder({
      ...baseOrder,
      redirectUrl: 'https://example.com/task',
    })

    expect(result.order.id).toBeTruthy()
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ stockDeducted: 1, productPrice: 99 }),
      expect.anything()
    )
  })

  it('无选项产品保持原有行为：没有选项级跳转配置也照常做单', async () => {
    vi.mocked(readProduct).mockResolvedValue({ ...baseProduct, options: [] } as never)

    const result = await orderService.createOrder({
      productId: 'p1',
      userId: 'u1',
      userName: '张三',
      userPhone: '13400005565',
    })

    expect(result.order.id).toBeTruthy()
    expect(insertOrder).toHaveBeenCalledTimes(1)
  })

  it('选项只配了小程序码图（无外链）时照常下单，订单跳转链接保持空串', async () => {
    vi.mocked(readProduct).mockResolvedValue({
      ...baseProduct,
      options: [{ label: '默认', limit: '', redirectUrl: '', scanImageUrl: '/uploads/docqrcodes/docqr_abc.png' }],
    } as never)

    const result = await orderService.createOrder(baseOrder)

    expect(result.order.id).toBeTruthy()
    // 小程序码不参与订单跳转：导出/交单里的「跳转链接」列该单为空
    expect(insertOrder).toHaveBeenCalledWith(
      expect.objectContaining({ optionLabel: '默认', redirectUrl: '' }),
      expect.anything()
    )
  })
})
