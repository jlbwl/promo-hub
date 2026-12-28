/**
 * 渠道经理端站内消息接口。
 *
 * 权限边界（与用户端 notification.controller 同一套约定）：
 * - 所有接口都要求登录态，并且只按 req.user.id 读写；
 * - 标记已读时再次以 managerId 作为 UPDATE 条件，即使拿到他人的消息 ID
 *   也无法改写或探测；
 * - 未读数只统计本人未读行，供顶栏角标使用。
 */
import type { Request, Response } from 'express'
import { ErrorCode, HttpStatus } from '@promo/shared'
import type { ManagerNotificationListResult, ManagerNotificationUnreadCount } from '@promo/shared/types'
import {
  countUnreadManagerNotifications,
  markManagerNotificationRead,
  markManagerNotificationsRead,
  readManagerNotificationOwnership,
  readManagerNotifications,
} from '../data/index.js'
import { asyncHandler, sendError, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'

const DEFAULT_PAGE_SIZE = 20
/** 批量已读上限：与通知写入分片一致，防止超大 IN 列表 */
const MAX_BATCH_READ = 200
/** 消息 ID 与库列宽一致，超长直接拒绝 */
const MAX_ID_LENGTH = 100

function resolveOwnerId(req: Request, res: Response): string | null {
  const authUser = req.user
  if (!authUser?.id) {
    sendError(res, '未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
    return null
  }
  return authUser.id
}

/** GET /managers/me/notifications：本人消息列表（时间倒序，分页） */
export const listMyManagerNotifications = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE)
    const [{ list, total }, unreadCount] = await Promise.all([
      readManagerNotifications(ownerId, { limit: pageSize, offset: (page - 1) * pageSize }),
      countUnreadManagerNotifications(ownerId),
    ])

    const payload: ManagerNotificationListResult = {
      list,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      unreadCount,
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/** GET /managers/me/notifications/unread-count：顶栏角标 */
export const getMyManagerUnreadCount = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const payload: ManagerNotificationUnreadCount = {
      unreadCount: await countUnreadManagerNotifications(ownerId),
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/** PUT /managers/me/notifications/read：批量标记本人消息已读（body.ids） */
export const markMyManagerNotificationsRead = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const rawIds = (req.body as { ids?: unknown } | undefined)?.ids
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BATCH_READ) {
      sendError(res, '消息 ID 列表不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    const ids = rawIds.map((item) => String(item || '').trim())
    if (ids.some((id) => !id || id.length > MAX_ID_LENGTH)) {
      sendError(res, '消息 ID 列表不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const updated = await markManagerNotificationsRead(ownerId, ids)
    sendSuccess(
      res,
      { updated, unreadCount: await countUnreadManagerNotifications(ownerId) },
      '已标记为已读'
    )
  }
)

/** PUT /managers/me/notifications/:id/read：标记本人单条消息已读（重复点击幂等） */
export const markMyManagerNotificationRead = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const id = String(req.params.id || '').trim()
    if (!id || id.length > MAX_ID_LENGTH) {
      sendError(res, '消息 ID 不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const ownership = await readManagerNotificationOwnership(ownerId, id)
    if (!ownership) {
      sendError(res, '消息不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
      return
    }
    if (!ownership.isRead) {
      await markManagerNotificationRead(ownerId, id)
    }
    const unreadCount = await countUnreadManagerNotifications(ownerId)
    sendSuccess(res, { id, isRead: true, unreadCount }, '已标记为已读')
  }
)
