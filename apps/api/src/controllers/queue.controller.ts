import logger from '../utils/logger.js'
import { Request, Response } from 'express'
import { getErrorMessage, type OrderQueueItem } from '@promo/shared'
import { sendSuccess, sendError } from '../utils/response.js'
import { productTeamScopeService, shouldApplyTeamScope } from '../services/ProductTeamScopeService.js'
import { readProduct } from '../data/index.js'
import {
  appendQueueItem,
  completeQueueItem,
  ORDER_QUEUE_LIMIT,
  pruneUnavailableQueueItems,
  readPendingQueueEntries,
  removeQueueItem,
  reorderQueue,
  type OrderQueueEntryRow,
} from '../data/index.js'

/**
 * 我的排单（产品大厅顶部待做队列）接口。
 *
 * 鉴权与越权口径（与仓库现有约定一致）：
 * - 路由全部挂 requireUser，读写只作用于 req.user.id，不接受前端传 userId；
 * - 别人的队列行一律按「不存在」返回 404，而不是 403，避免暴露他人资源是否存在。
 */

/** 产品摘要：仅已上架且对当前用户可见的产品才下发 */
type QueueProduct = NonNullable<OrderQueueItem['product']>

function toQueueProduct(row: OrderQueueEntryRow): QueueProduct {
  return {
    id: row.productId,
    title: row.productTitle,
    coverImage: row.productCoverImage,
    price: row.productPrice,
    prepayRatio: row.productPrepayRatio,
  }
}

/**
 * 行 → 接口视图。
 *
 * 可见性口径：
 * - 已下架 / 产品已删除的条目不会走到这里：下架出口与读取前清理都会把它们从队列移除
 *   （见 data/orderQueue.removeQueueItemsByProductId / pruneUnavailableQueueItems）；
 *   `productStatus` 非 published 的情况只可能来自「清理之后、读取之前」的竞态，
 *   前端仍按「已下架」标记并禁止跳详情，不额外处理；
 * - 不在当前用户团队可见范围内：product 为 null 且 productStatus 为空串（不泄露状态），
 *   前端渲染「产品不可用」占位，只能移出（与产品大厅同口径的 teamScope 判定）；
 * - 管理员不受团队范围限制，产品摘要原样下发。
 * 条目本身不删：队列序号必须连续，前端「已在排单的显示序号」才能与接口一致。
 */
function toQueueItem(row: OrderQueueEntryRow, visibleIds: Set<string> | null): OrderQueueItem {
  const hasProduct = row.productStatus !== ''
  const visible = visibleIds === null ? hasProduct : hasProduct && visibleIds.has(row.productId)
  return {
    id: row.id,
    productId: row.productId,
    sortOrder: row.sortOrder,
    status: 'pending',
    product: visible ? toQueueProduct(row) : null,
    productStatus: visible ? row.productStatus : '',
  }
}

/**
 * 团队可见性批量判定：管理员不过滤（返回 null 表示不做二次过滤）。
 * 与列表/详情/下单/收藏同一口径，队列接口不能绕过。
 */
async function resolveVisibleProductIds(
  rows: OrderQueueEntryRow[],
  user: Request['user']
): Promise<Set<string> | null> {
  if (rows.length === 0) return new Set<string>()
  if (!shouldApplyTeamScope(user?.role)) return null
  const teamName = await productTeamScopeService.resolveActorTeamName(user)
  return productTeamScopeService.visibleProductIds(rows.map((row) => row.productId), teamName)
}

/**
 * GET /api/queue：当前用户 pending 队列，按 sortOrder 升序（序号从 0 开始，前端展示 +1）
 *
 * 读取前先清理「产品已不存在 / 已下架」的残留条目（下架出口已同步清理，这里是兜底），
 * 清理后剩余序号由数据层压回连续，接口拿到的队列天然连续编号。
 */
export const getQueue = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id
    if (!userId) {
      return sendError(res, '未登录或会话已过期，请重新登录', 401)
    }
    const pruned = await pruneUnavailableQueueItems(userId)
    if (pruned > 0) {
      logger.info('[我的排单] 读取时清理了下架/失效条目', { userId, pruned })
    }
    const rows = await readPendingQueueEntries(userId)
    const visibleIds = await resolveVisibleProductIds(rows, req.user)
    sendSuccess(res, rows.map((row) => toQueueItem(row, visibleIds)))
  } catch (error) {
    logger.error('[我的排单] 获取队列失败:', { error: getErrorMessage(error) })
    sendError(res, '获取排单失败', 500, 500)
  }
}

/**
 * POST /api/queue：加入队列（sortOrder = 当前最大值 + 1）
 * 产品必须存在、已上架，且对当前用户所属团队可见（不满足一律按不可用处理）
 */
export const addQueueItem = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id
    if (!userId) {
      return sendError(res, '未登录或会话已过期，请重新登录', 401)
    }
    const rawProductId = (req.body as { productId?: unknown })?.productId
    const productId = typeof rawProductId === 'string' ? rawProductId.trim() : ''
    if (!productId) {
      return sendError(res, '缺少必要参数', 400)
    }

    const product = await readProduct(productId)
    if (!product) {
      return sendError(res, '产品不存在', 404, 404)
    }
    if (product.status !== 'published') {
      return sendError(res, '该产品已下架', 400)
    }
    if (shouldApplyTeamScope(req.user?.role)) {
      const teamName = await productTeamScopeService.resolveActorTeamName(req.user)
      if (!(await productTeamScopeService.isVisibleToTeam(productId, teamName))) {
        // 与列表口径一致：对当前用户不可见的产品按「不存在」返回，不泄露其存在性
        return sendError(res, '产品不存在', 404, 404)
      }
    }

    const result = await appendQueueItem(userId, productId)
    if (!result.ok) {
      if (result.reason === 'limit') {
        return sendError(
          res,
          `排单已达上限（${ORDER_QUEUE_LIMIT} 个），请先完成或移出部分产品`,
          400
        )
      }
      return sendError(res, '该产品已在排单中', 400)
    }
    sendSuccess(res, { id: result.id, sortOrder: result.sortOrder }, '已加入排单')
  } catch (error) {
    logger.error('[我的排单] 加入队列失败:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '加入排单失败'), 500)
  }
}

/**
 * DELETE /api/queue/:id：移出队列，后面记录 sortOrder 自动减 1
 */
export const deleteQueueItem = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id
    if (!userId) {
      return sendError(res, '未登录或会话已过期，请重新登录', 401)
    }
    const id = String(req.params.id || '')
    if (!id) {
      return sendError(res, '缺少必要参数', 400)
    }
    const result = await removeQueueItem(userId, id)
    if (result === 'not_found') {
      return sendError(res, '排单不存在', 404, 404)
    }
    sendSuccess(res, null, '已移出排单')
  } catch (error) {
    logger.error('[我的排单] 移出队列失败:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '移出排单失败'), 500)
  }
}

/**
 * PATCH /api/queue/:id/done：标记完成，后面记录 sortOrder 自动减 1（第 2 个顶到第 1 位）
 */
export const markQueueItemDone = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id
    if (!userId) {
      return sendError(res, '未登录或会话已过期，请重新登录', 401)
    }
    const id = String(req.params.id || '')
    if (!id) {
      return sendError(res, '缺少必要参数', 400)
    }
    const result = await completeQueueItem(userId, id)
    if (result === 'not_found') {
      return sendError(res, '排单不存在', 404, 404)
    }
    sendSuccess(res, null, '已完成')
  } catch (error) {
    logger.error('[我的排单] 标记完成失败:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '标记完成失败'), 500)
  }
}

/**
 * PUT /api/queue/reorder：批量更新顺序
 * body.ids 必须与当前 pending 集合完全一致（既不能少、不能多、不能重复）
 */
export const reorderQueueItems = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id
    if (!userId) {
      return sendError(res, '未登录或会话已过期，请重新登录', 401)
    }
    const rawIds = (req.body as { ids?: unknown })?.ids
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return sendError(res, '缺少必要参数', 400)
    }
    const ids = rawIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    // 重复 id 直接拒绝：重复意味着前端拿的不是一份合法的队列快照
    if (ids.length !== rawIds.length || new Set(ids).size !== ids.length) {
      return sendError(res, '排序参数不正确', 400)
    }

    const result = await reorderQueue(userId, ids)
    if (result === 'mismatch') {
      return sendError(res, '排单已变化，请刷新后重试', 400)
    }
    sendSuccess(res, null, '排序已更新')
  } catch (error) {
    logger.error('[我的排单] 调整顺序失败:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '调整顺序失败'), 500)
  }
}
