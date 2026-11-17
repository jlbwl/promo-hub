import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import type { OrderRow } from '../../data-memory.js'

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../data/index.js', () => ({
  readOrdersByCreatedDate: vi.fn(),
  readManagers: vi.fn(),
  readAdminById: vi.fn(),
  readMarkableOrder: vi.fn(),
  upsertOrderReceipt: vi.fn(),
  deleteOrderReceipt: vi.fn(),
  insertOperationLog: vi.fn(),
}))

vi.mock('../../data-memory.js', () => ({
  getOrdersPaginated: vi.fn(),
}))

import {
  deleteOrderReceipt,
  readAdminById,
  readManagers,
  readMarkableOrder,
  readOrdersByCreatedDate,
  upsertOrderReceipt,
} from '../../data/index.js'
import { getOrdersPaginated } from '../../data-memory.js'
import { getDailyOrders, updateDailyOrderReceived } from '../dailyOrder.controller.js'
import type { DailyOrderResult } from '../../utils/dailyOrders.js'

const makeReq = (
  query: Record<string, unknown> = {},
  options: { body?: Record<string, unknown>; params?: Record<string, string>; user?: unknown } = {}
): Request =>
  ({
    query,
    body: options.body || {},
    params: options.params || {},
    user: options.user,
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
    data: DailyOrderResult
  }

const makeOrder = (overrides: Partial<OrderRow> = {}): OrderRow =>
  ({
    id: 'o_1',
    managerId: 'm_1',
    teamName: '团队A',
    productName: '产品A',
    productPrice: 100,
    status: 'approved',
    createdAt: '2026-11-17T01:00:00.000Z',
    ...overrides,
  }) as OrderRow

const manager = (id: string, name: string, teamName?: string) =>
  ({ id, name, username: `${id}_user`, teamName }) as never

describe('dailyOrder.controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readManagers).mockResolvedValue([])
  })

  it('缺少日期返回 400', async () => {
    const res = makeRes()
    await getDailyOrders(makeReq(), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(jsonPayload(res).message).toContain('日期格式不正确')
  })

  it('非法日历日期返回 400', async () => {
    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-13-40' }), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(readOrdersByCreatedDate).not.toHaveBeenCalled()
  })

  it('按渠道经理与团队分组并计算小计与总计（驳回单金额按 0）', async () => {
    vi.mocked(readManagers).mockResolvedValue([
      manager('m_1', '经理甲', '甲渠道'),
      manager('m_2', '经理乙'),
    ])
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ id: 'o_1', productPrice: 100 }),
      makeOrder({ id: 'o_2', productPrice: 200, status: 'rejected' }),
      makeOrder({ id: 'o_3', managerId: 'm_2', teamName: '团队B', productPrice: 50 }),
      makeOrder({ id: 'o_4', managerId: 'm_2', teamName: '', productPrice: 30 }),
    ])

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    expect(readOrdersByCreatedDate).toHaveBeenCalledWith('2026-11-17')
    const payload = jsonPayload(res)
    expect(payload.code).toBe(0)
    expect(payload.data.timeField).toBe('createdAt')
    expect(payload.data.timeFieldLabel).toBe('做单时间')

    const [first, second] = payload.data.groups
    expect(first.managerName).toBe('经理甲')
    expect(first.managerTeamName).toBe('甲渠道')
    expect(first.orderCount).toBe(2)
    expect(first.amount).toBe(100)
    expect(first.teams[0].teamName).toBe('团队A')
    expect(first.teams[0].orderCount).toBe(2)
    expect(first.teams[0].amount).toBe(100)

    expect(second.managerName).toBe('经理乙')
    expect(second.amount).toBe(80)
    expect(second.teams.map((team) => team.teamName)).toEqual(['团队B', '未归属团队'])

    expect(payload.data.total).toEqual({ orderCount: 4, amount: 180, receivedCount: 0 })
  })

  it('读取时下发已收单状态，并在团队/经理/总计维度给出已收单数量', async () => {
    vi.mocked(readManagers).mockResolvedValue([manager('m_1', '经理甲')])
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ id: 'o_1', received: true, receivedByName: '管理员' }),
      makeOrder({ id: 'o_2', received: false }),
      makeOrder({ id: 'o_3', received: true }),
    ])

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    const payload = jsonPayload(res).data
    expect(payload.groups[0].receivedCount).toBe(2)
    expect(payload.groups[0].teams[0].receivedCount).toBe(2)
    expect(payload.total).toEqual({ orderCount: 3, amount: 300, receivedCount: 2 })
    expect(payload.groups[0].teams[0].orders.map((order) => order.received)).toEqual([true, false, true])
    // 金额口径不受标记影响
    expect(payload.groups[0].amount).toBe(300)
  })

  it('标记已收单：写入标记人并返回最新状态', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(readAdminById).mockResolvedValue({ id: 'a_1', name: '管理员甲' } as never)
    vi.mocked(upsertOrderReceipt).mockResolvedValue({
      orderId: 'o_1',
      markedBy: 'a_1',
      markedByName: '管理员甲',
      markedAt: '2026-11-17 10:00:00',
    })

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: true },
        user: { id: 'a_1', role: 'admin', phone: '13600000000' },
      }),
      res
    )

    expect(upsertOrderReceipt).toHaveBeenCalledWith('o_1', 'a_1', '管理员甲')
    expect(deleteOrderReceipt).not.toHaveBeenCalled()
    expect(jsonPayload(res).data).toEqual({
      orderId: 'o_1',
      received: true,
      receivedAt: '2026-11-17 10:00:00',
      receivedByName: '管理员甲',
    })
  })

  it('取消标记：删除标记记录，重复调用同样成功', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: false },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(deleteOrderReceipt).toHaveBeenCalledWith('o_1')
    expect(upsertOrderReceipt).not.toHaveBeenCalled()
    expect(jsonPayload(res).data).toEqual({
      orderId: 'o_1',
      received: false,
      receivedAt: null,
      receivedByName: '',
    })
  })

  it('标记参数非法返回 400，订单不存在返回 404', async () => {
    const badRes = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, { params: { orderId: 'o_1' }, body: { received: 'yes' } }),
      badRes
    )
    expect(badRes.status).toHaveBeenCalledWith(400)
    expect(readMarkableOrder).not.toHaveBeenCalled()

    vi.mocked(readMarkableOrder).mockResolvedValue(null)
    const missingRes = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, { params: { orderId: 'o_missing' }, body: { received: true } }),
      missingRes
    )
    expect(missingRes.status).toHaveBeenCalledWith(404)
    expect(upsertOrderReceipt).not.toHaveBeenCalled()
  })

  it('订单经理不在经理表时用 managerId 兜底，不丢数据', async () => {
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ managerId: 'm_unknown', teamName: '团队A' }),
      makeOrder({ id: 'o_2', managerId: '', teamName: '' }),
    ])

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    const names = jsonPayload(res).data.groups.map((group) => group.managerName)
    expect(names).toContain('m_unknown')
    expect(names).toContain('未归属渠道经理')
  })

  it('经理表读取失败时仍返回订单数据，名称退化为 managerId', async () => {
    vi.mocked(readManagers).mockRejectedValue(new Error('db down'))
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([makeOrder({ managerId: 'm_1' })])

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    expect(res.status).not.toHaveBeenCalled()
    expect(jsonPayload(res).data.groups[0].managerName).toBe('m_1')
  })

  it('数据库查询失败时降级到内存并按日取完', async () => {
    vi.mocked(readOrdersByCreatedDate).mockRejectedValue(new Error('db down'))
    vi.mocked(getOrdersPaginated).mockResolvedValue({ list: [makeOrder()], total: 1 })

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    expect(getOrdersPaginated).toHaveBeenCalledWith({
      createdStartDate: '2026-11-17',
      createdEndDate: '2026-11-17',
      page: 1,
      pageSize: expect.any(Number),
    })
    expect(jsonPayload(res).data.total.orderCount).toBe(1)
  })
})
