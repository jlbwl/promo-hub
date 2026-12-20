/**
 * 用户端消息通知接口。
 *
 * 权限边界：
 * - 三个接口都要求登录态（requireAuth），并且只按 req.user.id 读写；
 * - 标记已读时再次以 userId 作为 UPDATE 条件，即使拿到他人的通知 ID 也无法改写/探测。
 */
import type { Request, Response } from 'express'
import { ErrorCode, HttpStatus } from '@promo/shared'
import type { NotificationListResult, NotificationUnreadCount } from '@promo/shared/types'
import {
  countUnreadNotificationBatches,
  markNotificationRead,
  readNotificationOwnership,
  readNotifications,
} from '../data/index.js'
import { asyncHandler, sendError, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'

const DEFAULT_PAGE_SIZE = 20
/** 通知 ID 与库列宽一致，超长直接拒绝，避免无意义的索引探测 */
const MAX_ID_LENGTH = 100

/** 未登录：直接写响应并返回 null */
function rejectUnauthenticated(res: Response): null {
  sendError(res, '未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
  return null
}

function resolveOwnerId(req: Request, res: Response): string | null {
  const authUser = req.user
  if (!authUser?.id) return rejectUnauthenticated(res)
  return authUser.id
}

/** GET /users/me/notifications：本人通知列表（时间倒序，分页） */
export const listMyNotifications = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_PAGE_SIZE)
    const [{ list, total }, unreadCount] = await Promise.all([
      readNotifications(ownerId, { limit: pageSize, offset: (page - 1) * pageSize }),
      countUnreadNotificationBatches(ownerId),
    ])

    const payload: NotificationListResult = {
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

/** GET /users/me/notifications/unread-count：底部导航未读批次角标 */
export const getMyUnreadNotificationCount = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return
    const payload: NotificationUnreadCount = {
      unreadCount: await countUnreadNotificationBatches(ownerId),
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/** PUT /users/me/notifications/:id/read：标记本人通知已读（重复点击幂等） */
export const markMyNotificationRead = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const id = String(req.params.id || '').trim()
    if (!id || id.length > MAX_ID_LENGTH) {
      sendError(res, '通知 ID 不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const ownership = await readNotificationOwnership(ownerId, id)
    if (!ownership) {
      sendError(res, '通知不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
      return
    }
    if (!ownership.isRead) {
      await markNotificationRead(ownerId, id)
    }
    sendSuccess(res, { id, isRead: true }, '已标记为已读')
  }
)
