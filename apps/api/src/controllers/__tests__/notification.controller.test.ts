/**
 * 消息通知接口：只读写当前登录用户本人的通知。
 *
 * 关注点：未登录 401、列表分页与未读数、标记已读的归属校验与幂等。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dataMocks = vi.hoisted(() => ({
  readNotifications: vi.fn(),
  countUnreadNotificationBatches: vi.fn(),
  readNotificationOwnership: vi.fn(),
  markNotificationRead: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import {
  getMyUnreadNotificationCount,
  listMyNotifications,
  markMyNotificationRead,
} from '../notification.controller.js'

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
      unreadCount?: number
      isRead?: boolean
      id?: string
    }
  }

const statusOf = (res: Response) =>
  (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number | undefined

const user = { id: 'u1', role: 'user' }

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readNotifications.mockResolvedValue({ list: [], total: 0 })
  dataMocks.countUnreadNotificationBatches.mockResolvedValue(0)
  dataMocks.readNotificationOwnership.mockResolvedValue(null)
  dataMocks.markNotificationRead.mockResolvedValue(undefined)
})

describe('GET /users/me/notifications', () => {
  it('按登录用户分页读取，并返回同口径未读批次数', async () => {
    dataMocks.readNotifications.mockResolvedValue({
      list: [{ id: 'ntf_1', type: 'prepayment', title: '预付款已打款', content: '', isRead: false, createdAt: '' }],
      total: 21,
    })
    dataMocks.countUnreadNotificationBatches.mockResolvedValue(4)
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
      unreadCount: 4,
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
  it('返回本人未读数', async () => {
    dataMocks.countUnreadNotificationBatches.mockResolvedValue(7)
    const res = createRes()
    await getMyUnreadNotificationCount({ user } as unknown as Request, res)
    expect(bodyOf(res).data).toEqual({ unreadCount: 7 })
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await getMyUnreadNotificationCount({ user: undefined } as unknown as Request, res)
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
