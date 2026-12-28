/**
 * 渠道经理端消息接口：只读写当前登录经理本人的消息。
 *
 * 关注点：未登录 401、列表分页与未读数、单条/批量已读的归属校验与幂等、
 * 非法 ID 列表的 400 防护。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

const dataMocks = vi.hoisted(() => ({
  readManagerNotifications: vi.fn(),
  countUnreadManagerNotifications: vi.fn(),
  markManagerNotificationsRead: vi.fn(),
  readManagerNotificationOwnership: vi.fn(),
  markManagerNotificationRead: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import {
  getMyManagerUnreadCount,
  listMyManagerNotifications,
  markMyManagerNotificationRead,
  markMyManagerNotificationsRead,
} from '../managerNotification.controller.js'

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
      list?: Array<{ id: string; isRead: boolean }>
      total?: number
      page?: number
      pageSize?: number
      totalPages?: number
      unreadCount?: number
      updated?: number
      id?: string
      isRead?: boolean
    }
  }

const statusOf = (res: Response) =>
  (res.status as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as number | undefined

const manager = { id: 'm1', role: 'manager', phone: '13900139000' }

const createReq = (overrides: Partial<Request> = {}): Request =>
  ({
    query: {},
    params: {},
    body: {},
    user: manager,
    ...overrides,
  }) as unknown as Request

const notice = {
  id: 'mntf_1',
  type: 'product_offline' as const,
  title: '产品「A」因同链接更高价产品上架被下架',
  content: '您的产品「A」已被系统下架…',
  isRead: false,
  createdAt: '2026-12-28T15:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readManagerNotifications.mockResolvedValue({ list: [notice], total: 1 })
  dataMocks.countUnreadManagerNotifications.mockResolvedValue(1)
  dataMocks.markManagerNotificationsRead.mockResolvedValue(1)
  dataMocks.readManagerNotificationOwnership.mockResolvedValue({ id: 'mntf_1', isRead: false })
  dataMocks.markManagerNotificationRead.mockResolvedValue(undefined)
})

describe('GET /managers/me/notifications', () => {
  it('按登录经理分页读取，并返回同口径未读数', async () => {
    const res = createRes()
    await listMyManagerNotifications(createReq({ query: { page: '1', pageSize: '20' } as never }), res)

    expect(dataMocks.readManagerNotifications).toHaveBeenCalledWith('m1', { limit: 20, offset: 0 })
    expect(dataMocks.countUnreadManagerNotifications).toHaveBeenCalledWith('m1')

    const body = bodyOf(res)
    expect(body.code).toBe(0)
    expect(body.data?.list?.[0].id).toBe('mntf_1')
    expect(body.data?.total).toBe(1)
    expect(body.data?.unreadCount).toBe(1)
  })

  it('未登录返回 401', async () => {
    const res = createRes()
    await listMyManagerNotifications(createReq({ user: undefined }), res)

    expect(statusOf(res)).toBe(401)
    expect(dataMocks.readManagerNotifications).not.toHaveBeenCalled()
  })
})

describe('GET /managers/me/notifications/unread-count', () => {
  it('只返回本人未读数（顶栏角标）', async () => {
    dataMocks.countUnreadManagerNotifications.mockResolvedValue(3)
    const res = createRes()
    await getMyManagerUnreadCount(createReq(), res)

    expect(dataMocks.countUnreadManagerNotifications).toHaveBeenCalledWith('m1')
    expect(bodyOf(res).data?.unreadCount).toBe(3)
  })
})

describe('PUT /managers/me/notifications/:id/read', () => {
  it('点开即已读：只改本人消息，并返回最新未读数', async () => {
    dataMocks.countUnreadManagerNotifications.mockResolvedValue(0)
    const res = createRes()
    await markMyManagerNotificationRead(createReq({ params: { id: 'mntf_1' } as never }), res)

    expect(dataMocks.readManagerNotificationOwnership).toHaveBeenCalledWith('m1', 'mntf_1')
    expect(dataMocks.markManagerNotificationRead).toHaveBeenCalledWith('m1', 'mntf_1')
    expect(bodyOf(res).data?.unreadCount).toBe(0)
  })

  it('已读消息重复点开不再写库', async () => {
    dataMocks.readManagerNotificationOwnership.mockResolvedValue({ id: 'mntf_1', isRead: true })
    const res = createRes()
    await markMyManagerNotificationRead(createReq({ params: { id: 'mntf_1' } as never }), res)

    expect(dataMocks.markManagerNotificationRead).not.toHaveBeenCalled()
  })

  it('不属于本人的消息返回 404，且不写库', async () => {
    dataMocks.readManagerNotificationOwnership.mockResolvedValue(null)
    const res = createRes()
    await markMyManagerNotificationRead(createReq({ params: { id: 'mntf_other' } as never }), res)

    expect(statusOf(res)).toBe(404)
    expect(dataMocks.markManagerNotificationRead).not.toHaveBeenCalled()
  })
})

describe('PUT /managers/me/notifications/read', () => {
  it('批量已读：按 ids 只改本人未读行，并返回最新未读数', async () => {
    dataMocks.countUnreadManagerNotifications.mockResolvedValue(0)
    const res = createRes()
    await markMyManagerNotificationsRead(
      createReq({ body: { ids: ['mntf_1', 'mntf_1', 'mntf_2'] } as never }),
      res
    )

    expect(dataMocks.markManagerNotificationsRead).toHaveBeenCalledWith('m1', ['mntf_1', 'mntf_1', 'mntf_2'])
    const body = bodyOf(res)
    expect(body.data?.updated).toBe(1)
    expect(body.data?.unreadCount).toBe(0)
  })

  it('ids 为空或非数组时返回 400，不写库', async () => {
    const res = createRes()
    await markMyManagerNotificationsRead(createReq({ body: { ids: 'mntf_1' } as never }), res)

    expect(statusOf(res)).toBe(400)
    expect(dataMocks.markManagerNotificationsRead).not.toHaveBeenCalled()
  })
})
