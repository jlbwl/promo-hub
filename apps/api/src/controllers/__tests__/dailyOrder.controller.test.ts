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
  readCustomersByTeamUserIds: vi.fn(),
  readCustomersByGroupNameKeys: vi.fn(),
  readManagers: vi.fn(),
  readAdminById: vi.fn(),
  readMarkableOrder: vi.fn(),
  updateOrderRemark: vi.fn(),
  insertOperationLog: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  commissionSettlementService: {
    markOrderReceived: vi.fn(),
    getOrderSummaries: vi.fn(),
    batchMarkPrepayPaid: vi.fn(),
  },
}))

vi.mock('../../data-memory.js', () => ({
  getOrdersPaginated: vi.fn(),
}))

import {
  insertOperationLog,
  readAdminById,
  readCustomersByGroupNameKeys,
  readCustomersByTeamUserIds,
  readManagers,
  readMarkableOrder,
  readOrdersByCreatedDate,
  updateOrderRemark,
} from '../../data/index.js'
import { commissionSettlementService } from '../../services/index.js'
import { getOrdersPaginated } from '../../data-memory.js'
import {
  batchMarkDailyPrepayPaid,
  getDailyOrders,
  updateDailyOrderReceived,
  updateDailyOrderRemark,
} from '../dailyOrder.controller.js'
import type { DailyOrderResult } from '../../utils/dailyOrders.js'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'

const makeReq = (
  query: Record<string, unknown> = {},
  options: { body?: Record<string, unknown>; params?: Record<string, string>; user?: unknown } = {}
): Request =>
  ({
    query,
    body: options.body || {},
    params: options.params || {},
    user: options.user,
    ip: '127.0.0.1',
    headers: { 'user-agent': 'vitest' },
  }) as unknown as Request

const makeRes = (): Response => {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response
  return res
}

const jsonPayload = <T = DailyOrderResult>(res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as {
    code: number
    message: string
    data: T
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
    vi.mocked(readCustomersByTeamUserIds).mockResolvedValue([])
    vi.mocked(readCustomersByGroupNameKeys).mockResolvedValue([])
    vi.mocked(commissionSettlementService.getOrderSummaries).mockResolvedValue(new Map())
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

    expect(payload.data.total).toEqual({
      orderCount: 4,
      amount: 180,
      receivedCount: 0,
      prepayAmountCents: 0,
    })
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
    expect(payload.total).toEqual({
      orderCount: 3,
      amount: 300,
      receivedCount: 2,
      prepayAmountCents: 0,
    })
    expect(payload.groups[0].teams[0].orders.map((order) => order.received)).toEqual([true, false, true])
    // 金额口径不受标记影响
    expect(payload.groups[0].amount).toBe(300)
  })

  it('应发预付款只统计已收单且预付仍有效的订单', async () => {
    vi.mocked(readManagers).mockResolvedValue([manager('m_1', '经理甲')])
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ id: 'o_pending', received: true }),
      makeOrder({ id: 'o_canceled', received: true }),
      makeOrder({ id: 'o_paid', received: true }),
      makeOrder({ id: 'o_reversed', received: true }),
      makeOrder({ id: 'o_not_received', received: false }),
    ])
    vi.mocked(commissionSettlementService.getOrderSummaries).mockResolvedValue(new Map([
      ['o_pending', { prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' } }],
      ['o_canceled', { prepay: { settlementId: 'cs_2', amountCents: 2000, status: 'canceled' } }],
      ['o_paid', { prepay: { settlementId: 'cs_3', amountCents: 1000, status: 'paid' } }],
      ['o_reversed', { prepay: { settlementId: 'cs_4', amountCents: 5000, status: 'reversed' } }],
      ['o_not_received', { prepay: { settlementId: 'cs_5', amountCents: 7000, status: 'pending' } }],
    ]) as never)

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    const payload = jsonPayload(res).data
    // 只计入 pending 3000 + paid 1000；作废、冲正、未收单一律不计
    expect(payload.groups[0].prepayAmountCents).toBe(4000)
    expect(payload.groups[0].teams[0].prepayAmountCents).toBe(4000)
    expect(payload.total.prepayAmountCents).toBe(4000)
    // 单数口径不变
    expect(payload.total.orderCount).toBe(5)
    expect(payload.total.receivedCount).toBe(4)
  })

  it('佣金摘要读取失败时返回 500，不把应发预付款降级为 0', async () => {
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([makeOrder({ received: true })])
    vi.mocked(commissionSettlementService.getOrderSummaries).mockRejectedValue(
      new Error('db unavailable')
    )

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    expect(res.status).toHaveBeenCalledWith(500)
  })

  it('标记已收单：走结算服务并返回预付信息', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(readAdminById).mockResolvedValue({ id: 'a_1', name: '管理员甲' } as never)
    vi.mocked(commissionSettlementService.markOrderReceived).mockResolvedValue({
      orderId: 'o_1',
      received: true,
      receivedAt: '2026-11-17 10:00:00',
      receivedByName: '管理员甲',
      prepay: {
        settlementId: 'cs_1',
        amountCents: 3000,
        status: 'pending',
        idempotencyKey: 'prepay:o_1',
        createdAt: '2026-11-17 10:00:00',
      },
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

    expect(commissionSettlementService.markOrderReceived).toHaveBeenCalledWith(
      'o_1',
      true,
      {
        id: 'a_1',
        name: '管理员甲',
        role: 'admin',
        ip: '127.0.0.1',
        userAgent: 'vitest',
      },
      undefined
    )
    expect(jsonPayload(res).data).toEqual({
      orderId: 'o_1',
      received: true,
      receivedAt: '2026-11-17 10:00:00',
      receivedByName: '管理员甲',
      prepay: {
        settlementId: 'cs_1',
        amountCents: 3000,
        status: 'pending',
        idempotencyKey: 'prepay:o_1',
        createdAt: '2026-11-17 10:00:00',
      },
      prepaySkipReason: undefined,
    })
  })

  it('取消标记：透传结算服务结果并保留审计动作', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(commissionSettlementService.markOrderReceived).mockResolvedValue({
      orderId: 'o_1',
      received: false,
      receivedAt: null,
      receivedByName: '',
      prepay: null,
    })

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: false },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(commissionSettlementService.markOrderReceived).toHaveBeenCalledWith(
      'o_1',
      false,
      expect.objectContaining({ id: 'a_1', role: 'admin' }),
      undefined
    )
    expect(jsonPayload(res).data).toEqual({
      orderId: 'o_1',
      received: false,
      receivedAt: null,
      receivedByName: '',
      prepay: null,
      prepaySkipReason: undefined,
    })
  })

  it('预付已打款时取消返回 409', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(commissionSettlementService.markOrderReceived).mockRejectedValue(
      new AppError('预付佣金已标记打款，无法取消收单', ErrorCode.CONFLICT, HttpStatus.CONFLICT)
    )

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: false },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(409)
    expect(jsonPayload(res).message).toContain('已标记打款')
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
    expect(commissionSettlementService.markOrderReceived).not.toHaveBeenCalled()
  })

  it('标记已收单时提交备注：备注去空白后随收单一次写入', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(readAdminById).mockResolvedValue({ id: 'a_1', name: '管理员甲' } as never)
    vi.mocked(commissionSettlementService.markOrderReceived).mockResolvedValue({
      orderId: 'o_1',
      received: true,
      receivedAt: '2026-11-17 10:00:00',
      receivedByName: '管理员甲',
      prepay: null,
    })

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: true, remark: '  复合码子任务A  ' },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(commissionSettlementService.markOrderReceived).toHaveBeenCalledWith(
      'o_1',
      true,
      expect.objectContaining({ id: 'a_1' }),
      '复合码子任务A'
    )
    expect(jsonPayload(res).data).toEqual(
      expect.objectContaining({ orderId: 'o_1', received: true, remark: '复合码子任务A' })
    )
  })

  it('取消标记不提交备注，备注保留在订单上', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(commissionSettlementService.markOrderReceived).mockResolvedValue({
      orderId: 'o_1',
      received: false,
      receivedAt: null,
      receivedByName: '',
      prepay: null,
    })

    const res = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { received: false, remark: '不应写入' },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(commissionSettlementService.markOrderReceived).toHaveBeenCalledWith(
      'o_1',
      false,
      expect.objectContaining({ id: 'a_1' }),
      undefined
    )
    expect(updateOrderRemark).not.toHaveBeenCalled()
  })

  it('备注格式非法或超长返回 400', async () => {
    const notStringRes = makeRes()
    await updateDailyOrderReceived(
      makeReq({}, { params: { orderId: 'o_1' }, body: { received: true, remark: 123 } }),
      notStringRes
    )
    expect(notStringRes.status).toHaveBeenCalledWith(400)

    const tooLongRes = makeRes()
    await updateDailyOrderRemark(
      makeReq({}, { params: { orderId: 'o_1' }, body: { remark: 'a'.repeat(501) } }),
      tooLongRes
    )
    expect(tooLongRes.status).toHaveBeenCalledWith(400)
    expect(updateOrderRemark).not.toHaveBeenCalled()
  })

  it('单独更新备注：只改订单备注，不影响收单与结算', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue({ id: 'o_1', productName: '产品A' })
    vi.mocked(updateOrderRemark).mockResolvedValue(true)

    const res = makeRes()
    await updateDailyOrderRemark(
      makeReq({}, {
        params: { orderId: 'o_1' },
        body: { remark: '子任务B' },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(updateOrderRemark).toHaveBeenCalledWith('o_1', '子任务B')
    expect(commissionSettlementService.markOrderReceived).not.toHaveBeenCalled()
    expect(jsonPayload(res).data).toEqual({ orderId: 'o_1', remark: '子任务B' })
    expect(jsonPayload(res).message).toContain('备注已保存')
  })

  it('单独更新备注：订单不存在返回 404', async () => {
    vi.mocked(readMarkableOrder).mockResolvedValue(null)

    const res = makeRes()
    await updateDailyOrderRemark(
      makeReq({}, { params: { orderId: 'o_missing' }, body: { remark: '子任务B' } }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(404)
    expect(updateOrderRemark).not.toHaveBeenCalled()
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

  it('读取时附带佣金阶段摘要', async () => {
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([makeOrder({ id: 'o_1' })])
    vi.mocked(commissionSettlementService.getOrderSummaries).mockResolvedValue(
      new Map([
        [
          'o_1',
          {
            prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' as const },
            tail: null,
            settled: false,
          },
        ],
      ])
    )

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    const order = jsonPayload(res).data.groups[0].teams[0].orders[0]
    expect(order.commission).toEqual({
      prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' },
      tail: null,
      settled: false,
    })
  })

  it('为团队分组附带脱敏收款信息（不返回完整账号与卡号）', async () => {
    vi.mocked(readManagers).mockResolvedValue([manager('m_1', '经理甲')])
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ id: 'o_1', userId: 'u_team', teamName: '团队A' }),
    ])
    vi.mocked(readCustomersByTeamUserIds).mockResolvedValue([
      {
        id: 'cust_1',
        teamUserId: 'u_team',
        groupName: '团队A',
        contactName: '张三',
        payMethod: 'alipay',
        alipayAccount: '13800138000',
        cardNo: '招商银行 6222 0212 3456 7890',
        alipayQrFileId: 'pqf_1',
        wechatQrFileId: '',
      } as never,
    ])

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    const team = jsonPayload(res).data.groups[0].teams[0]
    expect(team.teamUserId).toBe('u_team')
    expect(team.payment).toMatchObject({
      contactName: '张三',
      payMethodLabel: '支付宝',
      alipayAccountMasked: '138****8000',
      hasAlipayQr: true,
      hasWechatQr: false,
    })
    expect(team.payment?.cardNoMasked).toContain('7890')
    expect(JSON.stringify(team.payment)).not.toContain('13800138000')
    expect(JSON.stringify(team.payment)).not.toContain('6222')
  })

  it('收款信息读取失败不阻断每日收单，team.payment 保持未下发', async () => {
    vi.mocked(readOrdersByCreatedDate).mockResolvedValue([
      makeOrder({ id: 'o_1', userId: 'u_team' }),
    ])
    vi.mocked(readCustomersByTeamUserIds).mockRejectedValue(new Error('db down'))

    const res = makeRes()
    await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

    expect(res.status).not.toHaveBeenCalled()
    const team = jsonPayload(res).data.groups[0].teams[0]
    expect(team.payment).toBeUndefined()
    expect(jsonPayload(res).data.total.orderCount).toBe(1)
  })

  it('团队批量预付打款：未归属团队归一为空，并记录审计日志', async () => {
    vi.mocked(readAdminById).mockResolvedValue({ name: '管理员甲' } as never)
    vi.mocked(commissionSettlementService.batchMarkPrepayPaid).mockResolvedValue({
      date: '2026-11-22',
      teamName: '',
      managerId: '',
      paidCount: 2,
      paidAmountCents: 8000,
      skipped: [],
    })

    const res = makeRes()
    await batchMarkDailyPrepayPaid(
      makeReq({}, {
        body: { date: '2026-11-22', teamName: '未归属团队', managerId: '' },
        user: { id: 'a_1', role: 'admin', phone: '13600000000' },
      }),
      res
    )

    expect(commissionSettlementService.batchMarkPrepayPaid).toHaveBeenCalledWith(
      { date: '2026-11-22', teamName: '', managerId: '' },
      expect.objectContaining({ id: 'a_1', name: '管理员甲', role: 'admin', ip: '127.0.0.1' })
    )
    expect(insertOperationLog).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: 'update',
        targetType: 'settlement',
        targetId: 'prepay-batch:2026-11-22:all:未归属团队',
        detail: '成功 2 笔，跳过 0 笔，合计 ¥80.00',
      })
    )
    const payload = jsonPayload<{ paidCount: number }>(res)
    expect(payload.data.paidCount).toBe(2)
    expect(payload.message).toContain('已批量标记 2 笔')
  })

  it('团队批量预付打款：参数非法返回 400', async () => {
    const badDateRes = makeRes()
    await batchMarkDailyPrepayPaid(
      makeReq({}, { body: { date: '2026-13-40', teamName: '团队A' } }),
      badDateRes
    )
    expect(badDateRes.status).toHaveBeenCalledWith(400)

    const badTeamRes = makeRes()
    await batchMarkDailyPrepayPaid(
      makeReq({}, { body: { date: '2026-11-22', teamName: 123 } }),
      badTeamRes
    )
    expect(badTeamRes.status).toHaveBeenCalledWith(400)
    expect(commissionSettlementService.batchMarkPrepayPaid).not.toHaveBeenCalled()
  })

  it('团队批量预付打款：服务异常返回 500', async () => {
    vi.mocked(commissionSettlementService.batchMarkPrepayPaid).mockRejectedValue(
      new Error('db down')
    )

    const res = makeRes()
    await batchMarkDailyPrepayPaid(
      makeReq({}, {
        body: { date: '2026-11-22', teamName: '团队A' },
        user: { id: 'a_1', role: 'admin' },
      }),
      res
    )

    expect(res.status).toHaveBeenCalledWith(500)
    expect(jsonPayload(res).message).toBe('db down')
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

  it('生产环境数据库失败时返回 500，不再降级读取内存数据（H15）', async () => {
    const originalNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      vi.mocked(readOrdersByCreatedDate).mockRejectedValue(new Error('db down'))

      const res = makeRes()
      await getDailyOrders(makeReq({ date: '2026-11-17' }), res)

      expect(res.status).toHaveBeenCalledWith(500)
      expect(getOrdersPaginated).not.toHaveBeenCalled()
    } finally {
      process.env.NODE_ENV = originalNodeEnv
    }
  })
})
