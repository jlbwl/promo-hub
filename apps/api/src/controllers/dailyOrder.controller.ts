/**
 * 每日收单（管理员只读）
 *
 * 前端不再翻页拉全量后过滤：日期过滤与「渠道经理 → 团队」分组均由服务端完成。
 * 统计口径：做单时间 orders.createdAt（北京时间自然日）；排除已删除与已合并去重记录。
 */
import type { Request, Response } from 'express'
import { getErrorMessage, type Manager } from '@promo/shared'
import {
  readAdminById,
  readManagers,
  readMarkableOrder,
  readOrdersByCreatedDate,
} from '../data/index.js'
import { commissionSettlementService } from '../services/index.js'
import { getOrdersPaginated } from '../data-memory.js'
import type { OrderRow } from '../data-memory.js'
import { sendError, sendServerError, sendSuccess } from '../utils/response.js'
import { MAX_PAGE, MAX_PAGE_SIZE } from '../utils/pagination.js'
import { buildDailyOrderGroups } from '../utils/dailyOrders.js'
import { logAdminOperation } from '../utils/auditLog.js'
import logger from '../utils/logger.js'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 严格校验 YYYY-MM-DD（含真实日历日期，拒绝 2026-13-40 这类值） */
function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * 读取当日订单：数据库优先，失败时降级到内存存储（与订单列表的降级策略一致）。
 * 内存模式同样按做单日期过滤，分页取完，避免只拿到前 100 条。
 */
async function readDailyOrders(date: string): Promise<OrderRow[]> {
  try {
    return await readOrdersByCreatedDate(date)
  } catch (error) {
    logger.warn('[每日收单] 数据库查询失败，降级到内存:', { error: getErrorMessage(error) })
    const list: OrderRow[] = []
    for (let page = 1; page <= MAX_PAGE; page += 1) {
      const result = await getOrdersPaginated({
        createdStartDate: date,
        createdEndDate: date,
        page,
        pageSize: MAX_PAGE_SIZE,
      })
      list.push(...result.list)
      if (result.list.length < MAX_PAGE_SIZE || list.length >= result.total) break
    }
    return list
  }
}

/**
 * GET /admin/daily-orders?date=YYYY-MM-DD
 * 返回指定日期按渠道经理分组的做单数据，含团队小计与当日总计。
 */
export const getDailyOrders = async (req: Request, res: Response): Promise<void> => {
  const rawDate = req.query.date
  const date = typeof rawDate === 'string' ? rawDate : ''

  if (!isValidDate(date)) {
    sendError(res, '日期格式不正确，需为 YYYY-MM-DD', 400)
    return
  }

  try {
    const orders = await readDailyOrders(date)

    // 经理名称仅用于展示；读取失败时退化为显示 managerId，不影响订单数据本身
    let managers: Manager[] = []
    try {
      managers = await readManagers()
    } catch (error) {
      logger.warn('[每日收单] 读取渠道经理失败，使用 ID 兜底:', { error: getErrorMessage(error) })
    }

    // 佣金阶段摘要仅用于展示；读取失败不影响收单数据本身
    let ordersWithCommission: OrderRow[] = orders
    if (orders.length > 0) {
      try {
        const summaries = await commissionSettlementService.getOrderSummaries(
          orders.map((order) => order.id)
        )
        ordersWithCommission = orders.map((order) => {
          const commission = summaries.get(order.id)
          return commission ? { ...order, commission } : order
        })
      } catch (error) {
        logger.warn('[每日收单] 读取佣金阶段失败，跳过展示:', { error: getErrorMessage(error) })
      }
    }

    sendSuccess(res, buildDailyOrderGroups(date, ordersWithCommission, managers), '获取成功')
  } catch (error) {
    sendServerError(res, error, '获取每日收单数据失败')
  }
}

/**
 * PUT /admin/daily-orders/:orderId/received
 * 逐条标记/取消标记「已收单」；状态持久化到 daily_order_receipts，并记录操作日志。
 */
export const updateDailyOrderReceived = async (req: Request, res: Response): Promise<void> => {
  const orderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : ''
  const received = req.body?.received

  if (!orderId) {
    sendError(res, '订单号不能为空', 400)
    return
  }
  if (typeof received !== 'boolean') {
    sendError(res, 'received 必须为布尔值', 400)
    return
  }

  try {
    // 只允许标记当日收单页展示的有效订单（未删除、未合并）
    const order = await readMarkableOrder(orderId)
    if (!order) {
      sendError(res, '订单不存在或不可标记', 404)
      return
    }

    const admin = req.user?.id ? await readAdminById(req.user.id) : null
    const adminName = admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || ''

    // 收单标记与预付流水在同一事务内完成；已打款时取消会被服务层拒绝（409）
    const result = await commissionSettlementService.markOrderReceived(orderId, received, {
      id: req.user?.id || '',
      name: adminName,
      role: req.user?.role || '',
      ip: req.ip || '',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
    })

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: orderId,
      targetName: order.productName || orderId,
      detail: received ? `标记已收单（订单 ${orderId}）` : `取消已收单标记（订单 ${orderId}）`,
    })

    sendSuccess(
      res,
      {
        orderId: result.orderId,
        received: result.received,
        receivedAt: result.receivedAt,
        receivedByName: result.receivedByName,
        prepay: result.prepay,
        prepaySkipReason: result.prepaySkipReason,
      },
      received ? '已标记为已收单' : '已取消已收单标记'
    )
    return
  } catch (error) {
    sendServerError(res, error, '更新已收单标记失败')
  }
}

/**
 * PUT /admin/daily-orders/:orderId/complete
 * 管理员确认订单完成：写 completedAt 并生成尾款结算流水（幂等）。
 */
export const completeDailyOrder = async (req: Request, res: Response): Promise<void> => {
  const orderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : ''

  if (!orderId) {
    sendError(res, '订单号不能为空', 400)
    return
  }

  try {
    // 只允许操作当日收单页展示的有效订单（未删除、未合并）
    const order = await readMarkableOrder(orderId)
    if (!order) {
      sendError(res, '订单不存在或不可确认完成', 404)
      return
    }

    const admin = req.user?.id ? await readAdminById(req.user.id) : null
    const adminName = admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || ''

    const result = await commissionSettlementService.completeOrder(orderId, {
      id: req.user?.id || '',
      name: adminName,
      role: req.user?.role || '',
      ip: req.ip || '',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
    })

    const tailDetail = result.tail
      ? `尾款 ${(result.tail.amountCents / 100).toFixed(2)} 元`
      : result.tailSkipReason
        ? `未生成尾款（${result.tailSkipReason}）`
        : '无尾款'
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: orderId,
      targetName: order.productName || orderId,
      detail: `确认订单完成（订单 ${orderId}，${tailDetail}）`,
    })

    sendSuccess(
      res,
      {
        orderId: result.orderId,
        completedAt: result.completedAt,
        tail: result.tail,
        tailSkipReason: result.tailSkipReason,
        settled: result.settled,
      },
      '已确认订单完成'
    )
    return
  } catch (error) {
    sendServerError(res, error, '确认订单完成失败')
  }
}
