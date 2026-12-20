/**
 * 消息通知接口：只读写当前登录用户本人的通知。
 *
 * 关注点：未登录 401、列表分页与未对账批次数、标记已读的归属校验与幂等、
 * 一键对账（整批确认、幂等、系统通知不计入、操作日志字段）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dataMocks = vi.hoisted(() => ({
  readNotifications: vi.fn(),
  readNotificationBatchGroups: vi.fn(),
  countUnreconciledNotificationBatches: vi.fn(),
  readNotificationOwnership: vi.fn(),
  markNotificationRead: vi.fn(),
  markNotificationsRead: vi.fn(),
  reconcileNotificationBatches: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../utils/auditLog.js', () => ({ logAdminOperation: vi.fn() }))

import {
  getMyUnreadNotificationCount,
  listMyNotificationBatches,
  listMyNotifications,
  markMyNotificationRead,
  markMyNotificationsRead,
  reconcileMyNotifications,
} from '../notification.controller.js'
import { logAdminOperation } from '../../utils/auditLog.js'

const createRes = () => {
  const res = { json: vi.fn(), status: vi.fn() } as unknown as Response
  ;(res.status as unknown as ReturnType<typeof vi.fn>).mockReturnValue(res)
  return res
}

const bodyOf = (res: Response) =>
  (res.json as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
    code: number
    message: string
    data?: {
      list?: Array<{ id: string }>
      total?: number
      page?: number
      pageSize?: number
      totalPages?: number
      unreconciledCount?: number
      reconciledBatches?: number
      reconciledRows?: number
      isRead?: boolean
      id?: string
    }
  }

const statusOf = (res: Response) =>
  (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number | undefined

const user = { id: 'u1', role: 'user', nickname: '张三', phone: '13800138000' }

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readNotifications.mockResolvedValue({ list: [], total: 0 })
  dataMocks.readNotificationBatchGroups.mockResolvedValue({ list: [], total: 0 })
  dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(0)
  dataMocks.readNotificationOwnership.mockResolvedValue(null)
  dataMocks.markNotificationRead.mockResolvedValue(undefined)
  dataMocks.markNotificationsRead.mockResolvedValue(0)
  dataMocks.reconcileNotificationBatches.mockResolvedValue({
    reconciledBatches: 0,
    reconciledRows: 0,
    batchNos: [],
  })
})

describe('GET /users/me/notifications', () => {
  it('按登录用户分页读取，并返回同口径未对账批次数', async () => {
    dataMocks.readNotifications.mockResolvedValue({
      list: [{ id: 'ntf_1', type: 'prepayment', title: '预付款已打款', content: '', isRead: false, createdAt: '' }],
      total: 21,
    })
    dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(4)
    const res = createRes()

    await listMyNotifications(
      { user, query: { page: '2', pageSize: '10' } } as unknown as Request,
      res
    )

    expect(dataMocks.readNotifications).toHaveBeenCalledWith('u1', { limit: 10, offset: 10 })
    expect(bodyOf(res).data).toMatchObject({
      total: 21,
      page: 2,
      pageSize: 10,
      totalPages: 3,
      unreconciledCount: 4,
    })
  })

  it('未登录返回 401，不读任何通知', async () => {
    const res = createRes()
    await listMyNotifications({ user: undefined, query: {} } as unknown as Request, res)
    expect(statusOf(res)).toBe(401)
    expect(dataMocks.readNotifications).not.toHaveBeenCalled()
  })

  it('pageSize 超上限时按 100 截断，避免一次拉全表', async () => {
    const res = createRes()
    await listMyNotifications(
      { user, query: { page: '1', pageSize: '9999' } } as unknown as Request,
      res
    )
    expect(dataMocks.readNotifications).toHaveBeenCalledWith('u1', { limit: 100, offset: 0 })
  })
})

describe('GET /users/me/notifications/unread-count', () => {
  it('返回本人未对账批次数', async () => {
    dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(7)
    const res = createRes()
    await getMyUnreadNotificationCount({ user } as unknown as Request, res)
    expect(bodyOf(res).data).toEqual({ unreconciledCount: 7 })
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await getMyUnreadNotificationCount({ user: undefined } as unknown as Request, res)
    expect(statusOf(res)).toBe(401)
  })
})

describe('GET /users/me/notifications/batches', () => {
  it('按类型分页读取批次聚合，并返回同口径未对账批次数', async () => {
    dataMocks.readNotificationBatchGroups.mockResolvedValue({
      list: [
        {
          batchType: 'prepay',
          batchNo: 'PAY20261220-BABCDEF',
          count: 2,
          unreadCount: 1,
          amountCents: 5000,
          latestAt: '2026-12-20T13:00:00.000Z',
          reconciled: false,
          list: [],
        },
      ],
      total: 11,
    })
    dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(3)
    const res = createRes()

    await listMyNotificationBatches(
      { user, query: { type: 'prepay', page: '2', pageSize: '10' } } as unknown as Request,
      res
    )

    expect(dataMocks.readNotificationBatchGroups).toHaveBeenCalledWith('u1', {
      limit: 10,
      offset: 10,
      batchType: 'prepay',
    })
    expect(bodyOf(res).data).toMatchObject({
      total: 11,
      page: 2,
      pageSize: 10,
      totalPages: 2,
      unreconciledCount: 3,
    })
  })

  it('非法批次类型返回 400，不查库', async () => {
    const res = createRes()
    await listMyNotificationBatches(
      { user, query: { type: 'unknown' } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(400)
    expect(dataMocks.readNotificationBatchGroups).not.toHaveBeenCalled()
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await listMyNotificationBatches({ user: undefined, query: {} } as unknown as Request, res)
    expect(statusOf(res)).toBe(401)
  })
})

describe('PUT /users/me/notifications/read', () => {
  it('批量标记本人通知已读，并返回更新条数与未对账角标', async () => {
    dataMocks.markNotificationsRead.mockResolvedValue(2)
    dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(1)
    const res = createRes()

    await markMyNotificationsRead(
      { user, body: { ids: ['ntf_1', 'ntf_2'] } } as unknown as Request,
      res
    )

    expect(dataMocks.markNotificationsRead).toHaveBeenCalledWith('u1', ['ntf_1', 'ntf_2'])
    // 已读不改变对账状态，角标仍是 1
    expect(bodyOf(res).data).toMatchObject({ updated: 2, unreconciledCount: 1 })
  })

  it('空列表 / 超长 ID 返回 400，不改数据', async () => {
    const res = createRes()
    await markMyNotificationsRead({ user, body: { ids: [] } } as unknown as Request, res)
    expect(statusOf(res)).toBe(400)

    const res2 = createRes()
    await markMyNotificationsRead(
      { user, body: { ids: ['x'.repeat(101)] } } as unknown as Request,
      res2
    )
    expect(statusOf(res2)).toBe(400)
    expect(dataMocks.markNotificationsRead).not.toHaveBeenCalled()
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await markMyNotificationsRead(
      { user: undefined, body: { ids: ['ntf_1'] } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(401)
  })
})

describe('PUT /users/me/notifications/:id/read', () => {
  it('本人未读通知标记成功', async () => {
    dataMocks.readNotificationOwnership.mockResolvedValue({ id: 'ntf_1', isRead: false })
    const res = createRes()

    await markMyNotificationRead(
      { user, params: { id: 'ntf_1' } } as unknown as Request,
      res
    )

    expect(dataMocks.readNotificationOwnership).toHaveBeenCalledWith('u1', 'ntf_1')
    expect(dataMocks.markNotificationRead).toHaveBeenCalledWith('u1', 'ntf_1')
    expect(bodyOf(res).data).toEqual({ id: 'ntf_1', isRead: true })
  })

  it('已读通知重复点击不重复写库（幂等）', async () => {
    dataMocks.readNotificationOwnership.mockResolvedValue({ id: 'ntf_1', isRead: true })
    const res = createRes()

    await markMyNotificationRead({ user, params: { id: 'ntf_1' } } as unknown as Request, res)

    expect(dataMocks.markNotificationRead).not.toHaveBeenCalled()
    expect(bodyOf(res).data).toEqual({ id: 'ntf_1', isRead: true })
  })

  it('通知不存在或不属于本人时 404，且不改任何数据', async () => {
    const res = createRes()
    await markMyNotificationRead(
      { user, params: { id: 'ntf_other' } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(404)
    expect(dataMocks.markNotificationRead).not.toHaveBeenCalled()
  })

  it('非法 ID 直接 400，不查库', async () => {
    const res = createRes()
    await markMyNotificationRead({ user, params: { id: '' } } as unknown as Request, res)
    expect(statusOf(res)).toBe(400)
    expect(dataMocks.readNotificationOwnership).not.toHaveBeenCalled()
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await markMyNotificationRead(
      { user: undefined, params: { id: 'ntf_1' } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(401)
  })
})

describe('POST /users/me/notifications/reconcile', () => {
  it('一键对账确认当前分类全部未对账批次，写入操作日志并返回最新角标', async () => {
    dataMocks.reconcileNotificationBatches.mockResolvedValue({
      reconciledBatches: 2,
      reconciledRows: 5,
      batchNos: ['PAY20261220-BABCDEF', 'PAY20261220-CCCCCCC'],
    })
    dataMocks.countUnreconciledNotificationBatches.mockResolvedValue(1)
    const res = createRes()

    await reconcileMyNotifications(
      { user, body: { type: 'prepay' } } as unknown as Request,
      res
    )

    // 只按当前登录用户对账，操作人取本人昵称
    expect(dataMocks.reconcileNotificationBatches).toHaveBeenCalledWith(
      'u1',
      { batchType: 'prepay', batchNo: undefined },
      '张三'
    )
    expect(bodyOf(res).data).toEqual({
      reconciledBatches: 2,
      reconciledRows: 5,
      unreconciledCount: 1,
    })

    // 操作日志：谁、对哪个批次类型/批次号、结果
    expect(logAdminOperation).toHaveBeenCalledTimes(1)
    const [loggedReq, info] = vi.mocked(logAdminOperation).mock.calls[0]
    expect((loggedReq as Request).user).toEqual(user)
    expect(info).toMatchObject({
      operationType: 'update',
      targetType: 'notification',
      targetId: 'prepay:*',
      targetName: '结算中心对账',
    })
    const detail = JSON.parse(String(info.detail)) as {
      summary: string
      meta: Record<string, unknown>
    }
    expect(detail.summary).toContain('预付款批次')
    expect(detail.meta).toEqual({
      批次类型: '预付款批次',
      批次号: '全部',
      批次数: 2,
      条数: 5,
      结果: '已对账',
    })
  })

  it('单批次对账把批次号写进日志对象标识，重复确认不报错且记录 0 结果', async () => {
    dataMocks.reconcileNotificationBatches.mockResolvedValue({
      reconciledBatches: 0,
      reconciledRows: 0,
      batchNos: [],
    })
    const res = createRes()

    await reconcileMyNotifications(
      { user, body: { type: 'settlement', batchNo: 'ST20261215000001' } } as unknown as Request,
      res
    )

    expect(dataMocks.reconcileNotificationBatches).toHaveBeenCalledWith(
      'u1',
      { batchType: 'settlement', batchNo: 'ST20261215000001' },
      '张三'
    )
    expect(bodyOf(res).data).toEqual({
      reconciledBatches: 0,
      reconciledRows: 0,
      unreconciledCount: 0,
    })
    const [, info] = vi.mocked(logAdminOperation).mock.calls[0]
    expect(info.targetId).toBe('settlement:ST20261215000001')
    const detail = JSON.parse(String(info.detail)) as { meta: Record<string, unknown> }
    expect(detail.meta).toMatchObject({
      批次类型: '尾款结算批次',
      批次号: 'ST20261215000001',
      结果: '无未对账批次',
    })
  })

  it('系统通知不参与对账：type=system 直接 400，不写库也不写日志', async () => {
    const res = createRes()
    await reconcileMyNotifications(
      { user, body: { type: 'system' } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(400)
    expect(dataMocks.reconcileNotificationBatches).not.toHaveBeenCalled()
    expect(logAdminOperation).not.toHaveBeenCalled()
  })

  it('批次号超长直接 400，不查库', async () => {
    const res = createRes()
    await reconcileMyNotifications(
      { user, body: { type: 'prepay', batchNo: 'x'.repeat(65) } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(400)
    expect(dataMocks.reconcileNotificationBatches).not.toHaveBeenCalled()
  })

  it('未登录返回 401，且不写日志', async () => {
    const res = createRes()
    await reconcileMyNotifications(
      { user: undefined, body: { type: 'prepay' } } as unknown as Request,
      res
    )
    expect(statusOf(res)).toBe(401)
    expect(dataMocks.reconcileNotificationBatches).not.toHaveBeenCalled()
    expect(logAdminOperation).not.toHaveBeenCalled()
  })
})
