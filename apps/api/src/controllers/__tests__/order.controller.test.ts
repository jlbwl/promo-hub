import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Request, Response } from 'express'

// Mock 依赖模块（避免真实 MySQL / 文件系统）
vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
  maskPhone: (phone: string) => phone,
}))

vi.mock('../../services/index.js', () => ({
  orderService: {
    createOrder: vi.fn(),
    getOrders: vi.fn(),
    getMergedOrders: vi.fn(),
    getOrderUserOptions: vi.fn(),
    adminDeleteOrder: vi.fn(),
    deleteUserOrder: vi.fn(),
    purgeOrder: vi.fn(),
    getDeletedOrders: vi.fn(),
    restoreOrder: vi.fn(),
    submitFundAccount: vi.fn(),
    cleanupStaleUnsubmittedOrders: vi.fn(),
    submitOrders: vi.fn(),
    updateUserOrderRemark: vi.fn(),
    getSubmissionCalendarCounts: vi.fn(),
    reviewOrder: vi.fn(),
    settleOrder: vi.fn(),
    updateOrderTeamName: vi.fn(),
  },
  commissionSettlementService: {
    getOrderSummaries: vi.fn(async () => new Map()),
  },
}))

vi.mock('../../data/index.js', () => ({
  insertOperationLog: vi.fn(),
  // H12：访客分享归因需校验分享人存在且启用
  readUser: vi.fn(async (id: string) => ({ id, status: 'active' })),
  readOrderReceiptsByOrderIds: vi.fn(async () => new Map()),
}))

vi.mock('../../data-memory.js', () => ({
  getOrdersPaginated: vi.fn(),
}))

import { commissionSettlementService, orderService } from '../../services/index.js'
import { insertOperationLog, readOrderReceiptsByOrderIds, readUser } from '../../data/index.js'
import { getOrdersPaginated, type OrderRow } from '../../data-memory.js'
import { AppError } from '@promo/shared'
import {
  createOrder,
  getOrders,
  getMergedOrders,
  adminDeleteOrder,
  deleteUserOrder,
  restoreUserOrder,
  purgeUserOrder,
  submitFundAccount,
  submitMyOrders,
  saveMyOrderRemark,
  getMySubmissionCalendar,
  reviewOrder,
  settleOrder,
} from '../order.controller.js'

const makeReq = (overrides: Partial<Request> & { user?: unknown } = {}): Request =>
  ({
    body: {},
    query: {},
    params: {},
    user: undefined,
    ...overrides,
  }) as unknown as Request

const makeRes = (): Response => {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response
  return res
}

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as {
    code: number
    message: string
    data: unknown
  }

describe('order.controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // M3 审计日志需要读取返回的订单快照，默认给一个最小订单
    const snapshot = { id: 'o_1', userName: '', productName: '', productPrice: 0 } as unknown as OrderRow
    vi.mocked(orderService.reviewOrder).mockResolvedValue(snapshot)
    vi.mocked(orderService.settleOrder).mockResolvedValue(snapshot)
  })

  describe('createOrder 做单归属模型', () => {
    const orderResult = {
      order: { id: 'o_1' } as unknown as OrderRow,
      remainingStock: 9,
    }

    it('登录用户做单归属本人（userId 取自会话，防伪造）', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1' },
        user: { id: 'u_self', role: 'user' },
      })

      await createOrder(req, makeRes())

      expect(orderService.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_self' })
      )
    })

    it('幂等键可从 Idempotency-Key 头读取并透传给服务层', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1' },
        headers: { 'idempotency-key': 'key-header' },
        user: { id: 'u_self', role: 'user' },
      })

      await createOrder(req, makeRes())

      expect(vi.mocked(orderService.createOrder).mock.calls[0][0]).toEqual(
        expect.objectContaining({ idempotencyKey: 'key-header' })
      )
    })

    it('未携带幂等键时按缺省透传，保持既有行为', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1' },
        user: { id: 'u_self', role: 'user' },
      })

      await createOrder(req, makeRes())

      expect(vi.mocked(orderService.createOrder).mock.calls[0][0].idempotencyKey).toBeUndefined()
    })

    it('访客做单且无 sharerId 时返回 401（不允许生成无归属订单）', async () => {
      const res = makeRes()
      const req = makeReq({ body: { productId: 'p_1', userPhone: '13800000001' } })

      await createOrder(req, res)

      expect(res.status).toHaveBeenCalledWith(401)
      expect(jsonPayload(res).message).toBe('请先登录后再下单')
      expect(jsonPayload(res).data).toMatchObject({ reason: 'NO_ATTRIBUTION' })
      expect(orderService.createOrder).not.toHaveBeenCalled()
    })

    it('访客 sharerId 为空字符串时同样 401，不落库', async () => {
      const res = makeRes()
      const req = makeReq({ body: { productId: 'p_1', sharerId: '' } })

      await createOrder(req, res)

      expect(res.status).toHaveBeenCalledWith(401)
      expect(jsonPayload(res).message).toBe('请先登录后再下单')
      expect(orderService.createOrder).not.toHaveBeenCalled()
    })

    it('访客分享人不存在时返回 400，不落库', async () => {
      vi.mocked(readUser).mockResolvedValueOnce(null)
      const res = makeRes()
      const req = makeReq({ body: { productId: 'p_1', sharerId: 'u_missing' } })

      await createOrder(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(jsonPayload(res).message).toBe('分享人不存在或已失效')
      expect(orderService.createOrder).not.toHaveBeenCalled()
    })

    it('访客分享人已禁用时返回 400，不落库', async () => {
      vi.mocked(readUser).mockResolvedValueOnce({ id: 'u_disabled', status: 'disabled' } as never)
      const res = makeRes()
      const req = makeReq({ body: { productId: 'p_1', sharerId: 'u_disabled' } })

      await createOrder(req, res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(jsonPayload(res).message).toBe('分享人不存在或已失效')
      expect(orderService.createOrder).not.toHaveBeenCalled()
    })

    it('客户端伪造 userId/userPhone 不影响归属（强制取会话身份）', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1', userId: 'u_fake', userPhone: '13800000002' },
        user: { id: 'u_self', role: 'user' },
      })

      await createOrder(req, makeRes())

      expect(orderService.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_self' })
      )
    })

    it('访客通过分享链接做单归属分享者', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1', sharerId: 'u_sharer' },
      })

      await createOrder(req, makeRes())

      expect(orderService.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_sharer' })
      )
      expect(vi.mocked(readUser)).toHaveBeenCalledWith('u_sharer')
    })

    it('已登录用户带 sharerId 时仍归属登录人，分享归因不覆盖登录态', async () => {
      vi.mocked(orderService.createOrder).mockResolvedValue(orderResult)
      const req = makeReq({
        body: { productId: 'p_1', sharerId: 'u_sharer' },
        user: { id: 'u_self', role: 'user' },
      })

      await createOrder(req, makeRes())

      expect(orderService.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_self' })
      )
    })

    it('缺少产品ID应返回 400', async () => {
      const res = makeRes()

      await createOrder(makeReq({ body: {} }), res)

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('service 抛错应透传错误码', async () => {
      vi.mocked(orderService.createOrder).mockRejectedValue(
        Object.assign(new Error('产品不存在'), { code: 404 })
      )
      const res = makeRes()

      await createOrder(
        makeReq({ body: { productId: 'p_x' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(404)
      expect(jsonPayload(res).message).toBe('产品不存在')
    })
  })

  describe('getOrders P1-7 越权防护', () => {
    const pageResult = { list: [], total: 0 }

    it('未登录应返回 401', async () => {
      const res = makeRes()

      await getOrders(makeReq({ user: undefined }), res)

      expect(res.status).toHaveBeenCalledWith(401)
    })

    it('user 角色强制只查自己的订单（忽略客户端伪造的 userId）', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      const req = makeReq({
        query: { userId: 'u_victim' }, // 尝试越权
        user: { id: 'u_self', role: 'user' },
      })

      await getOrders(req, makeRes())

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_self' })
      )
    })

    it('manager 角色强制只查自己团队（忽略客户端伪造的 managerId）', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      const req = makeReq({
        query: { managerId: 'm_victim' },
        user: { id: 'm_self', role: 'manager' },
      })

      await getOrders(req, makeRes())

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ managerId: 'm_self', userId: undefined })
      )
    })

    it('admin 角色可透传筛选参数查询全部', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      const req = makeReq({
        query: { userId: 'u_any', status: 'pending' },
        user: { id: 'a_1', role: 'admin' },
      })

      await getOrders(req, makeRes())

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'u_any', status: 'pending' })
      )
    })

    it('onlyDuplicate=true 透传服务端重单筛选', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      const req = makeReq({
        query: { onlyDuplicate: 'true' },
        user: { id: 'm_1', role: 'manager' },
      })

      await getOrders(req, makeRes())

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ onlyDuplicate: true })
      )
    })

    it('做单日期参数透传，非法值忽略', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: {
            createdStartDate: '2026-11-10',
            createdEndDate: '2026-11-12',
            reviewedStartDate: 'not-a-date',
          },
          user: { id: 'm_1', role: 'manager' },
        }),
        makeRes()
      )

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({
          createdStartDate: '2026-11-10',
          createdEndDate: '2026-11-12',
        })
      )
      // 非法审核日期不会下传
      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload.reviewedStartDate).toBeUndefined()
    })

    it('交单日期与排序参数透传，非法日期和非法排序忽略', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: {
            submittedStartDate: '2026-12-05',
            submittedEndDate: '2026-12-05',
            orderBy: 'submittedAt',
            createdStartDate: '2026-13-40',
          },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({
          submittedStartDate: '2026-12-05',
          submittedEndDate: '2026-12-05',
          orderBy: 'submittedAt',
        })
      )
      // 不存在的日历日期与白名单外的排序字段都不会下传
      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload.createdStartDate).toBeUndefined()
    })

    it('keyword 去首尾空格后透传，空白与非字符串忽略', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: { keyword: '  张三  ' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )
      expect(orderService.getOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({ keyword: '张三' })
      )

      // 数组形态（?keyword=a&keyword=b）不是合法关键字，不下传
      await getOrders(
        makeReq({
          query: { keyword: ['a', 'b'] } as unknown as Request['query'],
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )
      const arrPayload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(arrPayload.keyword).toBeUndefined()

      // 纯空白等价未传
      await getOrders(
        makeReq({
          query: { keyword: '   ' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )
      const blankPayload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(blankPayload.keyword).toBeUndefined()
    })

    it('keyword 超长截断到 50 字，避免超长 LIKE', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: { keyword: 'a'.repeat(80) },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload.keyword).toBe('a'.repeat(50))
    })

    it('orderBy 仅接受白名单字段', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: { orderBy: 'productPrice' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload.orderBy).toBeUndefined()
    })

    it('按用户姓名排序时透传排序方向，非法方向忽略', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue(pageResult)
      await getOrders(
        makeReq({
          query: { orderBy: 'userName', sortOrder: 'desc' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      expect(orderService.getOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({ orderBy: 'userName', sortOrder: 'desc' })
      )

      await getOrders(
        makeReq({
          query: { orderBy: 'userName', sortOrder: 'sideways' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload.sortOrder).toBeUndefined()
    })

    it('page 参数无效应返回 400', async () => {
      const res = makeRes()

      await getOrders(
        makeReq({ query: { page: '0' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('用户端订单列表下发已收单状态（一次批量查询）', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      vi.mocked(readOrderReceiptsByOrderIds).mockResolvedValue(
        new Map([
          ['o_1', { orderId: 'o_1', markedBy: 'a_1', markedByName: '管理员甲', markedAt: '2026-11-17 10:00:00' }],
        ])
      )
      const res = makeRes()

      await getOrders(makeReq({ user: { id: 'u_1', role: 'user' } }), res)

      expect(readOrderReceiptsByOrderIds).toHaveBeenCalledTimes(1)
      expect(readOrderReceiptsByOrderIds).toHaveBeenCalledWith(['o_1'])
      const data = jsonPayload(res).data as { list: Array<Record<string, unknown>> }
      expect(data.list[0]).toMatchObject({
        received: true,
        receivedAt: '2026-11-17 10:00:00',
        receivedByName: '管理员甲',
      })
    })

    it('管理端订单列表（佣金管理页数据源）下发已收单状态', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      vi.mocked(readOrderReceiptsByOrderIds).mockResolvedValue(
        new Map([
          ['o_1', { orderId: 'o_1', markedBy: 'a_1', markedByName: '管理员甲', markedAt: '2026-11-17 10:00:00' }],
        ])
      )
      const res = makeRes()

      await getOrders(makeReq({ user: { id: 'a_1', role: 'admin' } }), res)

      // 一次 IN 批量查询，不逐行查
      expect(readOrderReceiptsByOrderIds).toHaveBeenCalledTimes(1)
      expect(readOrderReceiptsByOrderIds).toHaveBeenCalledWith(['o_1'])
      const data = jsonPayload(res).data as { list: Array<Record<string, unknown>> }
      expect(data.list[0]).toMatchObject({
        received: true,
        receivedAt: '2026-11-17 10:00:00',
        receivedByName: '管理员甲',
      })
    })

    describe('getOrders 数据库故障兜底（H15）', () => {
      const originalNodeEnv = process.env.NODE_ENV

      afterEach(() => {
        process.env.NODE_ENV = originalNodeEnv
      })

      it('生产环境查询失败返回 500，且不读取内存降级数据', async () => {
        process.env.NODE_ENV = 'production'
        vi.mocked(orderService.getOrders).mockRejectedValue(new Error('db down'))
        const res = makeRes()

        await getOrders(makeReq({ user: { id: 'u_1', role: 'user' } }), res)

        expect(res.status).toHaveBeenCalledWith(500)
        expect(getOrdersPaginated).not.toHaveBeenCalled()
      })

      it('非生产环境仍降级到内存（保护本地开发）', async () => {
        process.env.NODE_ENV = 'test'
        vi.mocked(orderService.getOrders).mockRejectedValue(new Error('db down'))
        vi.mocked(getOrdersPaginated).mockResolvedValue({ list: [], total: 0 })
        const res = makeRes()

        await getOrders(makeReq({ user: { id: 'u_1', role: 'user' } }), res)

        expect(getOrdersPaginated).toHaveBeenCalledTimes(1)
        expect(res.status).not.toHaveBeenCalledWith(500)
      })
    })

    it('用户端订单列表下发预付快照比例与已打款金额', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      vi.mocked(commissionSettlementService.getOrderSummaries).mockResolvedValue(
        new Map([
          [
            'o_1',
            {
              prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'paid' },
              tail: null,
              settled: false,
              prepayRatio: 30,
            },
          ],
        ])
      )
      const res = makeRes()

      await getOrders(makeReq({ user: { id: 'u_1', role: 'user' } }), res)

      expect(commissionSettlementService.getOrderSummaries).toHaveBeenCalledWith(['o_1'])
      const data = jsonPayload(res).data as { list: Array<Record<string, unknown>> }
      expect(data.list[0]).toMatchObject({
        commission: {
          prepayRatio: 30,
          prepay: { amountCents: 3000, status: 'paid' },
        },
      })
    })

    it('经理端订单列表不下发佣金阶段摘要', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      const res = makeRes()

      await getOrders(makeReq({ user: { id: 'm_1', role: 'manager' } }), res)

      expect(commissionSettlementService.getOrderSummaries).not.toHaveBeenCalled()
      const data = jsonPayload(res).data as { list: Array<Record<string, unknown>> }
      expect('commission' in data.list[0]).toBe(false)
    })

    it('经理端订单列表不下发任何已收单字段', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      const res = makeRes()

      await getOrders(makeReq({ user: { id: 'm_1', role: 'manager' } }), res)

      expect(readOrderReceiptsByOrderIds).not.toHaveBeenCalled()
      const data = jsonPayload(res).data as { list: Array<Record<string, unknown>> }
      expect('received' in data.list[0]).toBe(false)
      expect('receivedAt' in data.list[0]).toBe(false)
      expect('receivedByName' in data.list[0]).toBe(false)
    })

    it('数据库失败应降级到内存分页', async () => {
      vi.mocked(orderService.getOrders).mockRejectedValue(new Error('db down'))
      vi.mocked(getOrdersPaginated).mockResolvedValue(pageResult)
      const res = makeRes()

      await getOrders(
        makeReq({ user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(getOrdersPaginated).toHaveBeenCalledTimes(1)
      const payload = jsonPayload(res)
      expect(payload.code).toBe(0)
      expect(payload.message).toBe('获取成功')
    })
  })

  describe('getOrders 已收单按天折叠（groupBy=receivedDay）', () => {
    it('received=1 时透传 groupBy，响应追加 days/totalDays 并按天计算总页数', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 12,
        totalDays: 6,
        days: [
          {
            date: '2026-12-18',
            count: 8,
            amount: 800,
            orders: [{ id: 'o_1' } as OrderRow],
            hasMore: true,
          },
        ],
      })
      vi.mocked(readOrderReceiptsByOrderIds).mockResolvedValue(
        new Map([
          ['o_1', { orderId: 'o_1', markedBy: 'a_1', markedByName: '管理员甲', markedAt: '2026-12-18 10:00:00' }],
        ])
      )
      const res = makeRes()

      await getOrders(
        makeReq({
          query: { received: '1', groupBy: 'receivedDay', page: '1', pageSize: '7' },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ received: true, groupBy: 'receivedDay', page: 1, pageSize: 7 })
      )
      const data = jsonPayload(res).data as {
        list: Array<Record<string, unknown>>
        days: Array<{ orders: Array<Record<string, unknown>> }>
        total: number
        totalDays: number
        totalPages: number
        pageSize: number
      }
      expect(data.total).toBe(12)
      expect(data.totalDays).toBe(6)
      expect(data.pageSize).toBe(7)
      expect(data.totalPages).toBe(1)
      // 天摘要与扁平列表同一份脱敏/收单标记口径
      expect(data.days[0].orders[0]).toMatchObject({ received: true, receivedAt: '2026-12-18 10:00:00' })
      expect(data.list[0]).toMatchObject({ received: true })
    })

    it('未带 received=1 时忽略 groupBy，仍按普通分页返回', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })
      const res = makeRes()

      await getOrders(
        makeReq({
          query: { groupBy: 'receivedDay', page: '1' },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ received: undefined })
      )
      const payload = vi.mocked(orderService.getOrders).mock.calls.at(-1)?.[0] as Record<string, unknown>
      expect(payload).not.toHaveProperty('groupBy')
      const data = jsonPayload(res).data as Record<string, unknown>
      expect('days' in data).toBe(false)
    })

    it('orderBy=receivedAt 进入白名单并透传', async () => {
      vi.mocked(orderService.getOrders).mockResolvedValue({
        list: [{ id: 'o_1' } as OrderRow],
        total: 1,
      })

      await getOrders(
        makeReq({
          query: { received: '1', orderBy: 'receivedAt' },
          user: { id: 'u_1', role: 'user' },
        }),
        makeRes()
      )

      expect(orderService.getOrders).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: 'receivedAt' })
      )
    })
  })

  describe('adminDeleteOrder 管理端删除', () => {
    it('成功删除并按会话身份记录可定位的操作日志', async () => {
      vi.mocked(orderService.adminDeleteOrder).mockResolvedValue({
        id: 'o_1',
        userName: '张三',
        userPhone: '13800000000',
        productName: '平安证券开户',
        productPrice: 199,
        status: 'pending',
        teamName: '一队',
      } as unknown as OrderRow)
      const res = makeRes()

      await adminDeleteOrder(
        makeReq({
          params: { id: 'o_1' },
          body: { reason: '测试', adminId: 'forged', adminPhone: '13700000000', adminName: '伪造管理员' },
          user: { id: 'a_1', phone: '13600000000', nickname: '超级管理员' },
        }),
        res
      )

      expect(orderService.adminDeleteOrder).toHaveBeenCalledWith('o_1')
      expect(insertOperationLog).toHaveBeenCalledWith(
        expect.objectContaining({
          // 身份取自会话，忽略请求体中的伪造值
          adminId: 'a_1',
          adminPhone: '13600000000',
          adminName: '超级管理员',
          operationType: 'delete',
          targetType: 'order',
          targetId: 'o_1',
        })
      )

      const logArg = vi.mocked(insertOperationLog).mock.calls[0][0] as {
        targetName: string
        detail: string
      }
      expect(logArg.targetName).not.toBe('订单')
      expect(logArg.targetName).toContain('张三')
      expect(logArg.targetName).toContain('¥199.00')

      const detail = JSON.parse(logArg.detail) as {
        summary: string
        meta: Record<string, string>
      }
      expect(detail.summary).toContain('o_1')
      expect(detail.meta['订单号']).toBe('o_1')
      expect(detail.meta['客户']).toBe('张三')
      // 手机号落库即脱敏，完整号码不得进入日志
      expect(detail.meta['客户手机号']).toBe('138****0000')
      expect(logArg.detail).not.toContain('13800000000')
      expect(jsonPayload(res).code).toBe(0)
    })

    it('service 抛错应透传错误码', async () => {
      vi.mocked(orderService.adminDeleteOrder).mockRejectedValue(
        Object.assign(new Error('订单不存在'), { code: 404 })
      )
      const res = makeRes()

      await adminDeleteOrder(
        makeReq({ params: { id: 'o_x' }, body: {} }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(404)
      expect(insertOperationLog).not.toHaveBeenCalled()
    })
  })

  describe('deleteUserOrder / restoreUserOrder 回收站', () => {
    it('软删除透传订单ID与用户ID（用户ID取自会话）', async () => {
      const res = makeRes()

      await deleteUserOrder(
        makeReq({ params: { id: 'o_1' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(orderService.deleteUserOrder).toHaveBeenCalledWith('o_1', 'u_1')
      expect(jsonPayload(res).message).toBe('已移至回收站')
    })

    it('恢复透传订单ID与用户ID（用户ID取自会话）', async () => {
      const res = makeRes()

      await restoreUserOrder(
        makeReq({ params: { id: 'o_1' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(orderService.restoreOrder).toHaveBeenCalledWith('o_1', 'u_1')
      expect(jsonPayload(res).message).toBe('恢复成功')
    })
  })

  describe('purgeUserOrder 用户自助永久删除留痕', () => {
    it('物理删除后按删除前快照写入可定位的审计日志', async () => {
      vi.mocked(orderService.purgeOrder).mockResolvedValue({
        id: 'o_1',
        userName: '张三',
        userPhone: '13800000000',
        productName: '平安证券开户',
        productPrice: 199,
        status: 'pending',
        teamName: '一队',
      } as unknown as OrderRow)
      const res = makeRes()

      await purgeUserOrder(
        makeReq({ params: { id: 'o_1' }, user: { id: 'u_1', role: 'user', phone: '13900000000' } }),
        res
      )

      expect(orderService.purgeOrder).toHaveBeenCalledWith('o_1', 'u_1')
      const logArg = vi.mocked(insertOperationLog).mock.calls[0]?.[0] as {
        targetId: string
        targetName: string
        detail: string
      }
      expect(logArg.targetId).toBe('o_1')
      expect(logArg.targetName).toContain('张三')
      expect(logArg.targetName).toContain('¥199.00')

      const detail = JSON.parse(logArg.detail) as { summary: string; meta: Record<string, string> }
      expect(detail.summary).toContain('o_1')
      expect(detail.meta['原状态']).toBe('待审核')
      expect(detail.meta['删除方式']).toContain('物理删除')
      expect(logArg.detail).not.toContain('13800000000')
      expect(jsonPayload(res).message).toBe('已永久删除')
    })

    it('未登录不删除也不留痕', async () => {
      const res = makeRes()

      await purgeUserOrder(makeReq({ params: { id: 'o_1' } }), res)

      expect(orderService.purgeOrder).not.toHaveBeenCalled()
      expect(insertOperationLog).not.toHaveBeenCalled()
      expect(res.status).toHaveBeenCalledWith(401)
    })

    it('服务端判定不可删时透传 409 且不写日志', async () => {
      vi.mocked(orderService.purgeOrder).mockRejectedValue(
        new AppError('存在 2 条关联业务数据，不允许删除', 409)
      )
      const res = makeRes()

      await purgeUserOrder(
        makeReq({ params: { id: 'o_1' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(409)
      expect(insertOperationLog).not.toHaveBeenCalled()
    })
  })

  describe('submitFundAccount 提交资金号', () => {
    it('缺少必要参数应返回 400', async () => {
      const res = makeRes()

      await submitFundAccount(
        makeReq({ body: { orderId: 'o_1' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('成功透传到 service（userId 取自会话）', async () => {
      const res = makeRes()

      await submitFundAccount(
        makeReq({ body: { orderId: 'o_1', fundAccount: 'FA123' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(orderService.submitFundAccount).toHaveBeenCalledWith('o_1', 'u_1', 'FA123')
      expect(jsonPayload(res).code).toBe(0)
    })
  })

  describe('submitMyOrders 交单备注', () => {
    beforeEach(() => {
      vi.mocked(orderService.submitOrders).mockResolvedValue({ submittedCount: 1, groups: [] })
    })

    const submittedInput = () => vi.mocked(orderService.submitOrders).mock.calls[0][1]

    it('逐单备注去除首尾空白后透传，空白备注丢弃', async () => {
      const res = makeRes()

      await submitMyOrders(
        makeReq({
          body: { excludeIds: [], remarks: { o_1: '  子任务A ', o_2: '   ' } },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      expect(orderService.submitOrders).toHaveBeenCalledWith('u_1', expect.objectContaining({ excludeIds: [] }))
      expect(submittedInput().remarks).toEqual({ o_1: '子任务A' })
      expect(jsonPayload(res).code).toBe(0)
    })

    it('未传备注时保持原有请求结构（不新增 remarks 键）', async () => {
      const res = makeRes()

      await submitMyOrders(
        makeReq({ body: { excludeIds: [] }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(submittedInput()).not.toHaveProperty('remarks')
      expect(jsonPayload(res).code).toBe(0)
    })

    it.each([
      ['数组', { excludeIds: [], remarks: ['x'] }],
      ['备注非字符串', { excludeIds: [], remarks: { o_1: 1 } }],
      ['备注超长', { excludeIds: [], remarks: { o_1: 'x'.repeat(501) } }],
    ])('remarks 格式非法（%s）返回 400 且不调用 service', async (_name, body) => {
      const res = makeRes()

      await submitMyOrders(makeReq({ body, user: { id: 'u_1', role: 'user' } }), res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(orderService.submitOrders).not.toHaveBeenCalled()
    })
  })

  describe('saveMyOrderRemark 用户保存备注', () => {
    it('去除首尾空白后按本人订单写入', async () => {
      const res = makeRes()
      vi.mocked(orderService.updateUserOrderRemark).mockResolvedValue(true)

      await saveMyOrderRemark(
        makeReq({
          params: { orderId: 'o_1' },
          body: { remark: '  子任务A ' },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      expect(orderService.updateUserOrderRemark).toHaveBeenCalledWith('u_1', 'o_1', '子任务A')
      expect(jsonPayload(res).code).toBe(0)
    })

    it('订单不可改（非本人/已收单）返回 404', async () => {
      const res = makeRes()
      vi.mocked(orderService.updateUserOrderRemark).mockResolvedValue(false)

      await saveMyOrderRemark(
        makeReq({
          params: { orderId: 'o_1' },
          body: { remark: '子任务A' },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(404)
      expect(jsonPayload(res).code).not.toBe(0)
    })

    it.each([
      ['备注非字符串', { remark: 1 }],
      ['备注超长', { remark: 'x'.repeat(501) }],
    ])('参数非法（%s）返回 400 且不调用 service', async (_name, body) => {
      const res = makeRes()

      await saveMyOrderRemark(
        makeReq({ params: { orderId: 'o_1' }, body, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(400)
      expect(orderService.updateUserOrderRemark).not.toHaveBeenCalled()
    })

    it('未登录返回 401', async () => {
      const res = makeRes()

      await saveMyOrderRemark(makeReq({ params: { orderId: 'o_1' }, body: { remark: 'x' } }), res)

      expect(res.status).toHaveBeenCalledWith(401)
      expect(orderService.updateUserOrderRemark).not.toHaveBeenCalled()
    })
  })

  describe('reviewOrder / settleOrder 审核结算', () => {
    it.each([
      ['无效操作', { action: 'delete' }],
      ['缺少操作', {}],
    ])('%s 应返回 400', async (_name, body) => {
      const res = makeRes()

      await reviewOrder(makeReq({ params: { id: 'o_1' }, body }), res)

      expect(res.status).toHaveBeenCalledWith(400)
      expect(orderService.reviewOrder).not.toHaveBeenCalled()
    })

    it('审核通过透传到 service', async () => {
      const res = makeRes()

      await reviewOrder(
        makeReq({ params: { id: 'o_1' }, body: { action: 'approve', reason: 'ok' } }),
        res
      )

      expect(orderService.reviewOrder).toHaveBeenCalledWith('o_1', {
        action: 'approve',
        reason: 'ok',
        force: false,
      })
      expect(jsonPayload(res).message).toBe('审核通过')
    })

    it('人工确认重单后透传 force=true', async () => {
      const res = makeRes()

      await reviewOrder(
        makeReq({ params: { id: 'o_1' }, body: { action: 'approve', force: true } }),
        res
      )

      expect(orderService.reviewOrder).toHaveBeenCalledWith('o_1', {
        action: 'approve',
        reason: undefined,
        force: true,
      })
    })

    it('经理审核时透传操作者用于归属校验', async () => {
      const res = makeRes()

      await reviewOrder(
        makeReq({
          params: { id: 'o_1' },
          body: { action: 'approve' },
          user: { id: 'm_1', role: 'manager' },
        }),
        res
      )

      expect(orderService.reviewOrder).toHaveBeenCalledWith('o_1', {
        action: 'approve',
        reason: undefined,
        force: false,
        operator: { id: 'm_1', role: 'manager', name: '', ip: '', userAgent: '' },
      })
    })

    it('无效结算操作应返回 400', async () => {
      const res = makeRes()

      await settleOrder(
        makeReq({ params: { id: 'o_1' }, body: { action: 'cancel' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(400)
    })

    it('结算到待发放透传到 service', async () => {
      const res = makeRes()

      await settleOrder(
        makeReq({ params: { id: 'o_1' }, body: { action: 'pending_payment' } }),
        res
      )

      expect(orderService.settleOrder).toHaveBeenCalledWith('o_1', {
        action: 'pending_payment',
      })
      expect(jsonPayload(res).message).toBe('已添加到待发放')
    })

    it('逐笔确认结算被拒绝，必须走结算批次', async () => {
      const res = makeRes()

      await settleOrder(
        makeReq({ params: { id: 'o_1' }, body: { action: 'paid' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(409)
      expect(jsonPayload(res).data?.reason).toBe('USE_SETTLEMENT_BATCH')
      expect(orderService.settleOrder).not.toHaveBeenCalled()
    })
  })

  describe('getMergedOrders 合并底账接口', () => {
    const payload = {
      masterOrderId: 'o_1',
      mergedCount: 2,
      totalCount: 3,
      list: [
        { id: 'o_1', role: 'master', source: 'user', originalStatus: 'pending', productName: '产品' },
        { id: 'o_dup_1', role: 'merged', source: 'user', originalStatus: 'pending', productName: '产品' },
        { id: 'o_dup_2', role: 'merged', source: 'manager', originalStatus: 'pending', productName: '产品' },
      ],
    }

    it('管理员 viewer 仅带角色，成功返回明细', async () => {
      vi.mocked(orderService.getMergedOrders).mockResolvedValue(payload as never)
      const res = makeRes()

      await getMergedOrders(
        makeReq({ params: { id: 'o_1' }, user: { id: 'a_1', role: 'admin' } }),
        res
      )

      expect(orderService.getMergedOrders).toHaveBeenCalledWith('o_1', { id: 'a_1', role: 'admin' })
      expect(jsonPayload(res)).toMatchObject({ code: 0, data: payload })
    })

    it('未登录返回 401 且不查询服务', async () => {
      const res = makeRes()

      await getMergedOrders(makeReq({ params: { id: 'o_1' } }), res)

      expect(res.status).toHaveBeenCalledWith(401)
      expect(orderService.getMergedOrders).not.toHaveBeenCalled()
    })

    it('越权 404 原样透传，不改成 403', async () => {
      vi.mocked(orderService.getMergedOrders).mockRejectedValue(new AppError('订单不存在', 404, 404))
      const res = makeRes()

      await getMergedOrders(
        makeReq({ params: { id: 'o_1' }, user: { id: 'm_other', role: 'manager' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(404)
      expect(jsonPayload(res)).toMatchObject({ code: 404, message: '订单不存在' })
    })

    it('无合并子项返回空列表（200）', async () => {
      const empty = { masterOrderId: 'o_1', mergedCount: 0, list: [] }
      vi.mocked(orderService.getMergedOrders).mockResolvedValue(empty as never)
      const res = makeRes()

      await getMergedOrders(
        makeReq({ params: { id: 'o_1' }, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).not.toHaveBeenCalledWith(404)
      expect(jsonPayload(res)).toMatchObject({ code: 0, data: empty })
    })
  })

  describe('getMySubmissionCalendar 日历按天单量', () => {
    it('按会话身份查询本人数据，返回页签口径的日期单量', async () => {
      vi.mocked(orderService.getSubmissionCalendarCounts).mockResolvedValue([
        { date: '2026-12-05', count: 3 },
      ])
      const res = makeRes()

      await getMySubmissionCalendar(
        makeReq({
          query: { tab: 'pendingReceipt', start: '2026-12-01', end: '2026-12-31' },
          user: { id: 'u_1', role: 'user' },
        }),
        res
      )

      // 归属只认会话身份，请求里的 userId 不参与
      expect(orderService.getSubmissionCalendarCounts).toHaveBeenCalledWith({
        userId: 'u_1',
        tab: 'pendingReceipt',
        start: '2026-12-01',
        end: '2026-12-31',
      })
      expect(jsonPayload(res)).toMatchObject({
        code: 0,
        data: {
          tab: 'pendingReceipt',
          start: '2026-12-01',
          end: '2026-12-31',
          days: [{ date: '2026-12-05', count: 3 }],
        },
      })
    })

    it.each([
      ['页签非法', { tab: 'unsubmitted', start: '2026-12-01', end: '2026-12-31' }],
      ['日期非法', { tab: 'received', start: '2026-12-32', end: '2026-12-31' }],
      ['起止颠倒', { tab: 'received', start: '2026-12-31', end: '2026-12-01' }],
      ['跨度超限', { tab: 'received', start: '2026-01-01', end: '2026-12-31' }],
    ])('参数非法（%s）返回 400 且不查统计', async (_name, query) => {
      const res = makeRes()

      await getMySubmissionCalendar(
        makeReq({ query, user: { id: 'u_1', role: 'user' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(400)
      expect(orderService.getSubmissionCalendarCounts).not.toHaveBeenCalled()
    })

    it('未登录返回 401', async () => {
      const res = makeRes()

      await getMySubmissionCalendar(
        makeReq({ query: { tab: 'received', start: '2026-12-01', end: '2026-12-31' } }),
        res
      )

      expect(res.status).toHaveBeenCalledWith(401)
      expect(orderService.getSubmissionCalendarCounts).not.toHaveBeenCalled()
    })
  })
})
