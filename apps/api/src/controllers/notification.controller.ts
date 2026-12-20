/**
 * 用户端消息通知接口。
 *
 * 权限边界：
 * - 所有接口都要求登录态（requireAuth），并且只按 req.user.id 读写；
 * - 标记已读 / 对账时再次以 userId 作为 UPDATE 条件，即使拿到他人的通知 ID
 *   或批次号也无法改写/探测；
 * - 对账与已读分离：isRead 表示「看没看过」，reconciledAt 表示「钱有没有查收确认」，
 *   角标按未对账批次数统计，系统通知不参与对账。
 */
import type { Request, Response } from 'express'
import { ErrorCode, HttpStatus } from '@promo/shared'
import type {
  NotificationBatchListResult,
  NotificationBatchType,
  NotificationListResult,
  NotificationReconcileResult,
  NotificationReadResult,
  NotificationUnreadCount,
} from '@promo/shared/types'
import {
  countUnreconciledNotificationBatches,
  markNotificationRead,
  markNotificationsRead,
  readNotificationBatchGroups,
  readNotificationOwnership,
  readNotifications,
  reconcileNotificationBatches,
} from '../data/index.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { asyncHandler, sendError, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'

const DEFAULT_PAGE_SIZE = 20
/** 结算中心按批次分页：单页批次数不追求大，避免一次带出过多明细 */
const DEFAULT_BATCH_PAGE_SIZE = 10
/** 批量已读上限：与通知写入分片一致，防止超大 IN 列表 */
const MAX_BATCH_READ = 200
/** 通知 ID 与库列宽一致，超长直接拒绝，避免无意义的索引探测 */
const MAX_ID_LENGTH = 100
/** 批次号与库列宽一致 */
const MAX_BATCH_NO_LENGTH = 64

const BATCH_TYPES: NotificationBatchType[] = ['prepay', 'settlement', 'system']

/** 参与对账的批次类型（系统通知不参与对账） */
const RECONCILABLE_TYPES: Array<'prepay' | 'settlement'> = ['prepay', 'settlement']

const RECONCILE_TYPE_LABELS: Record<'prepay' | 'settlement', string> = {
  prepay: '预付款批次',
  settlement: '尾款结算批次',
}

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
    const [{ list, total }, unreconciledCount] = await Promise.all([
      readNotifications(ownerId, { limit: pageSize, offset: (page - 1) * pageSize }),
      countUnreconciledNotificationBatches(ownerId),
    ])

    const payload: NotificationListResult = {
      list,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      unreconciledCount,
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/** GET /users/me/notifications/batches：结算中心按批次聚合（预付款/尾款/系统），时间倒序分页 */
export const listMyNotificationBatches = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const rawType = String(req.query.type || '').trim()
    if (rawType && !BATCH_TYPES.includes(rawType as NotificationBatchType)) {
      sendError(res, '批次类型不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    const batchType = (rawType || undefined) as NotificationBatchType | undefined
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, DEFAULT_BATCH_PAGE_SIZE)
    const [{ list, total }, unreconciledCount] = await Promise.all([
      readNotificationBatchGroups(ownerId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        batchType,
      }),
      countUnreconciledNotificationBatches(ownerId),
    ])

    const payload: NotificationBatchListResult = {
      list,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      unreconciledCount,
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/** PUT /users/me/notifications/read：批量标记本人通知已读（结算中心「全部已读」/单条） */
export const markMyNotificationsRead = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const rawIds = (req.body as { ids?: unknown } | undefined)?.ids
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > MAX_BATCH_READ) {
      sendError(res, '通知 ID 列表不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    const ids = rawIds.map((item) => String(item || '').trim())
    if (ids.some((id) => !id || id.length > MAX_ID_LENGTH)) {
      sendError(res, '通知 ID 列表不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const updated = await markNotificationsRead(ownerId, ids)
    const payload: NotificationReadResult = {
      updated,
      unreconciledCount: await countUnreconciledNotificationBatches(ownerId),
    }
    sendSuccess(res, payload, '已标记为已读')
  }
)

/** GET /users/me/notifications/unread-count：底部导航未对账批次角标 */
export const getMyUnreadNotificationCount = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return
    const payload: NotificationUnreadCount = {
      unreconciledCount: await countUnreconciledNotificationBatches(ownerId),
    }
    sendSuccess(res, payload, '获取成功')
  }
)

/**
 * POST /users/me/notifications/reconcile：一键对账（或单批次确认）。
 *
 * - body.type 只允许 prepay / settlement，system 直接 400（系统通知不参与对账）；
 * - body.batchNo 可选：不传表示确认该类型下全部未对账批次；
 * - 幂等：重复确认返回 0，不报错；
 * - 对账动作写入管理后台操作日志（失败不阻断主流程）。
 */
export const reconcileMyNotifications = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const ownerId = resolveOwnerId(req, res)
    if (!ownerId) return

    const body = (req.body || {}) as { type?: unknown; batchNo?: unknown }
    const type = String(body.type || '').trim()
    if (!RECONCILABLE_TYPES.includes(type as 'prepay' | 'settlement')) {
      sendError(
        res,
        '只能对预付款或尾款结算批次对账',
        ErrorCode.BAD_REQUEST,
        HttpStatus.BAD_REQUEST
      )
      return
    }
    const batchNo = body.batchNo === undefined || body.batchNo === null
      ? ''
      : String(body.batchNo).trim()
    if (batchNo.length > MAX_BATCH_NO_LENGTH) {
      sendError(res, '批次号不合法', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const batchType = type as 'prepay' | 'settlement'
    const operator = req.user?.nickname || req.user?.phone || ownerId
    const result = await reconcileNotificationBatches(
      ownerId,
      { batchType, batchNo: batchNo || undefined },
      operator
    )

    // 审计日志：沿用 operation_logs 既有写入方式；写入失败由 logAdminOperation 内部兜底
    const typeLabel = RECONCILE_TYPE_LABELS[batchType]
    const resultLabel = result.reconciledRows > 0 ? '已对账' : '无未对账批次'
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'notification',
      targetId: `${batchType}:${batchNo || '*'}`,
      targetName: '结算中心对账',
      detail: JSON.stringify({
        summary: `用户在结算中心对账：${typeLabel}${batchNo ? `「${batchNo}」` : '全部未对账批次'}，确认 ${result.reconciledBatches} 个批次 / ${result.reconciledRows} 条。`,
        meta: {
          批次类型: typeLabel,
          批次号: batchNo || '全部',
          批次数: result.reconciledBatches,
          条数: result.reconciledRows,
          结果: resultLabel,
        },
      }),
    })

    const payload: NotificationReconcileResult = {
      reconciledBatches: result.reconciledBatches,
      reconciledRows: result.reconciledRows,
      unreconciledCount: await countUnreconciledNotificationBatches(ownerId),
    }
    sendSuccess(res, payload, result.reconciledRows > 0 ? '对账成功' : '没有待对账批次')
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
