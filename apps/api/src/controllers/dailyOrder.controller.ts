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
  readCustomersByGroupNameKeys,
  readCustomersByTeamUserIds,
  readManagers,
  readMarkableOrder,
  readOrdersByCreatedDate,
  updateOrderRemark,
} from '../data/index.js'
import { commissionSettlementService, orderService } from '../services/index.js'
import { getOrdersPaginated } from '../data-memory.js'
import type { OrderRow } from '../data-memory.js'
import { sendError, sendServerError, sendSuccess } from '../utils/response.js'
import { MAX_PAGE, MAX_PAGE_SIZE } from '../utils/pagination.js'
import { allowMemoryFallback } from '../config/env.js'
import {
  attachTeamPaymentInfo,
  buildDailyOrderGroups,
  UNASSIGNED_TEAM_LABEL,
} from '../utils/dailyOrders.js'
import type { DailyOrderResult } from '../utils/dailyOrders.js'
import { teamNameKeyOf } from '../services/TeamNameService.js'
import { logAdminOperation } from '../utils/auditLog.js'
import logger from '../utils/logger.js'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
/** 订单备注最大长度（与 orders.remark 列一致） */
const MAX_REMARK_LENGTH = 500

/**
 * 解析收单备注：只接受字符串，去掉首尾空白；未提交时返回 undefined（不改备注）。
 * 返回 null 表示格式不合法。
 */
function parseRemark(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  return value.trim()
}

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
    // H15：生产环境禁止把数据库失败降级为本地文件数据（与订单列表/购物车/分类口径一致），
    // 否则故障时会把过期本地数据伪装成当日收单结果返回。
    if (!allowMemoryFallback()) throw error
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
 * 为每日收单结果补充团队收款信息（脱敏摘要）。
 * 只读展示，不影响任何金额口径；读取失败时仅记录日志，不阻断收单页。
 */
async function attachTeamPayments(result: DailyOrderResult): Promise<void> {
  try {
    const teamUserIds: string[] = []
    const teamNameKeys: string[] = []
    for (const group of result.groups) {
      for (const team of group.teams) {
        if (team.teamName !== UNASSIGNED_TEAM_LABEL) {
          teamNameKeys.push(teamNameKeyOf(team.teamName))
        }
        for (const order of team.orders) {
          if (order.userId) teamUserIds.push(order.userId)
        }
      }
    }

    const [byTeamUser, byName] = await Promise.all([
      readCustomersByTeamUserIds(teamUserIds),
      readCustomersByGroupNameKeys(teamNameKeys),
    ])

    const seen = new Set<string>()
    const cards = [...byTeamUser, ...byName].filter((card) => {
      if (seen.has(card.id)) return false
      seen.add(card.id)
      return true
    })
    attachTeamPaymentInfo(result, cards)
  } catch (error) {
    logger.warn('[每日收单] 读取团队收款信息失败，本次不展示:', {
      error: getErrorMessage(error),
    })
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
    // 交单保质期惰性清理（全量）：收单页打开时顺带废弃超期未交单，失败不阻断页面
    try {
      await orderService.cleanupStaleUnsubmittedOrders()
    } catch (cleanupError) {
      logger.warn('[交单保质期] 惰性清理失败，本次跳过:', { error: getErrorMessage(cleanupError) })
    }

    const orders = await readDailyOrders(date)

    // 经理名称仅用于展示；读取失败时退化为显示 managerId，不影响订单数据本身
    let managers: Manager[] = []
    try {
      managers = await readManagers()
    } catch (error) {
      logger.warn('[每日收单] 读取渠道经理失败，使用 ID 兜底:', { error: getErrorMessage(error) })
    }

    // 佣金阶段摘要用于展示与「应发预付款」汇总，必须与结算流水一致；
    // 读取失败直接报错，避免把当天应发金额静默显示为 0
    let ordersWithCommission: OrderRow[] = orders
    if (orders.length > 0) {
      const summaries = await commissionSettlementService.getOrderSummaries(
        orders.map((order) => order.id)
      )
      ordersWithCommission = orders.map((order) => {
        const commission = summaries.get(order.id)
        return commission ? { ...order, commission } : order
      })
    }

    const result = buildDailyOrderGroups(date, ordersWithCommission, managers)
    await attachTeamPayments(result)
    sendSuccess(res, result, '获取成功')
  } catch (error) {
    sendServerError(res, error, '获取每日收单数据失败')
  }
}

/**
 * PUT /admin/daily-orders/:orderId/received
 * 逐条标记/取消标记「已收单」；状态持久化到 daily_order_receipts，并记录操作日志。
 * 可选 remark：标记已收单时同事务写入订单备注（复合码子任务名称），取消标记不删除备注。
 */
export const updateDailyOrderReceived = async (req: Request, res: Response): Promise<void> => {
  const orderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : ''
  const received = req.body?.received
  const remark = parseRemark(req.body?.remark)

  if (!orderId) {
    sendError(res, '订单号不能为空', 400)
    return
  }
  if (typeof received !== 'boolean') {
    sendError(res, 'received 必须为布尔值', 400)
    return
  }
  if (remark === null) {
    sendError(res, '备注必须为字符串', 400)
    return
  }
  if (remark && remark.length > MAX_REMARK_LENGTH) {
    sendError(res, `备注不能超过 ${MAX_REMARK_LENGTH} 个字符`, 400)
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
    const result = await commissionSettlementService.markOrderReceived(
      orderId,
      received,
      {
        id: req.user?.id || '',
        name: adminName,
        role: req.user?.role || '',
        ip: req.ip || '',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
      },
      // 备注仅在标记已收单时写入，取消标记保留原备注
      received ? remark : undefined
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: orderId,
      targetName: order.productName || orderId,
      detail: received
        ? `标记已收单（订单 ${orderId}）${remark ? `，备注：${remark}` : ''}`
        : `取消已收单标记（订单 ${orderId}）`,
    })

    sendSuccess(
      res,
      {
        orderId: result.orderId,
        received: result.received,
        receivedAt: result.receivedAt,
        receivedByName: result.receivedByName,
        remark: received ? remark : undefined,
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
 * PUT /admin/daily-orders/:orderId/remark
 * 单独维护订单备注：收单前/后可随时修正，只改 orders.remark，不影响收单与结算口径。
 */
export const updateDailyOrderRemark = async (req: Request, res: Response): Promise<void> => {
  const orderId = typeof req.params.orderId === 'string' ? req.params.orderId.trim() : ''
  const remark = parseRemark(req.body?.remark)

  if (!orderId) {
    sendError(res, '订单号不能为空', 400)
    return
  }
  if (remark === null || remark === undefined) {
    sendError(res, '备注必须为字符串', 400)
    return
  }
  if (remark.length > MAX_REMARK_LENGTH) {
    sendError(res, `备注不能超过 ${MAX_REMARK_LENGTH} 个字符`, 400)
    return
  }

  try {
    const order = await readMarkableOrder(orderId)
    if (!order) {
      sendError(res, '订单不存在或不可编辑', 404)
      return
    }

    const updated = await updateOrderRemark(orderId, remark)
    if (!updated) {
      sendError(res, '订单不存在或不可编辑', 404)
      return
    }

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: orderId,
      targetName: order.productName || orderId,
      detail: remark
        ? `更新订单备注（订单 ${orderId}）：${remark}`
        : `清空订单备注（订单 ${orderId}）`,
    })

    sendSuccess(res, { orderId, remark }, remark ? '备注已保存' : '备注已清空')
    return
  } catch (error) {
    sendServerError(res, error, '更新订单备注失败')
  }
}

/**
 * POST /admin/daily-orders/receive-submitted
 * 「收下全部已交单」：把指定日期内已交单且未收单的订单批量标记已收单。
 * 逐笔复用 markOrderReceived（收单标记 + 预付流水同事务），单笔失败只记入跳过清单，不影响其它单。
 */
export const receiveSubmittedOrders = async (req: Request, res: Response): Promise<void> => {
  const rawDate = req.body?.date
  const date = typeof rawDate === 'string' ? rawDate.trim() : ''

  if (!isValidDate(date)) {
    sendError(res, '日期格式不正确，需为 YYYY-MM-DD', 400)
    return
  }

  try {
    const orders = await readDailyOrders(date)
    const candidates = orders.filter((order) => order.submitted && !order.received)

    if (candidates.length === 0) {
      sendSuccess(res, { receivedCount: 0, skipped: [] }, '该日期没有待收单的已交单订单')
      return
    }

    const admin = req.user?.id ? await readAdminById(req.user.id) : null
    const adminName = admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || ''
    const actor = {
      id: req.user?.id || '',
      name: adminName,
      role: req.user?.role || '',
      ip: req.ip || '',
      userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
    }

    const skipped: Array<{ orderId: string; productName: string; reason: string }> = []
    let receivedCount = 0
    for (const order of candidates) {
      try {
        await commissionSettlementService.markOrderReceived(order.id, true, actor)
        receivedCount += 1
      } catch (error) {
        skipped.push({
          orderId: order.id,
          productName: order.productName || '',
          reason: getErrorMessage(error, '标记失败'),
        })
      }
    }

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: `receive-submitted:${date}`,
      targetName: `每日收单批量收下已交单 ${date}`,
      detail: `成功 ${receivedCount} 笔，跳过 ${skipped.length} 笔`,
    })

    sendSuccess(
      res,
      { receivedCount, skipped },
      skipped.length > 0
        ? `已收单 ${receivedCount} 笔，${skipped.length} 笔失败`
        : `已收单 ${receivedCount} 笔`
    )
    return
  } catch (error) {
    sendServerError(res, error, '批量收单失败')
  }
}

/**
 * POST /admin/daily-orders/prepay-batch-paid
 * 按「做单日期 + 团队」批量标记预付已打款（可选限定渠道经理）。
 * 逐笔复用佣金核销的单条打款规则与操作人留痕，全部在同一事务内完成。
 */
export const batchMarkDailyPrepayPaid = async (req: Request, res: Response): Promise<void> => {
  const rawDate = req.body?.date
  const date = typeof rawDate === 'string' ? rawDate.trim() : ''
  const rawTeamName = req.body?.teamName
  const rawManagerId = req.body?.managerId

  if (!isValidDate(date)) {
    sendError(res, '日期格式不正确，需为 YYYY-MM-DD', 400)
    return
  }
  if (typeof rawTeamName !== 'string') {
    sendError(res, '团队名称不能为空', 400)
    return
  }
  if (rawManagerId !== undefined && typeof rawManagerId !== 'string') {
    sendError(res, 'managerId 必须为字符串', 400)
    return
  }

  // 页面上的「未归属团队」在库里对应空团队名，统一归一后再匹配
  const rawTeam = rawTeamName.trim()
  const teamName = rawTeam === UNASSIGNED_TEAM_LABEL ? '' : rawTeam
  const managerId = (rawManagerId || '').trim()

  try {
    const admin = req.user?.id ? await readAdminById(req.user.id) : null
    const adminName = admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || ''

    const result = await commissionSettlementService.batchMarkPrepayPaid(
      { date, teamName, managerId },
      {
        id: req.user?.id || '',
        name: adminName,
        role: req.user?.role || '',
        ip: req.ip || '',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
      }
    )

    const displayTeam = teamName || UNASSIGNED_TEAM_LABEL
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: `prepay-batch:${date}:${managerId || 'all'}:${displayTeam}`,
      targetName: `每日收单批量预付打款 ${date} ${displayTeam}`,
      detail: `成功 ${result.paidCount} 笔，跳过 ${result.skipped.length} 笔，合计 ¥${(
        result.paidAmountCents / 100
      ).toFixed(2)}`,
    })

    sendSuccess(
      res,
      result,
      result.paidCount > 0
        ? `已批量标记 ${result.paidCount} 笔预付打款`
        : '没有可打款的预付款'
    )
  } catch (error) {
    sendServerError(res, error, '批量标记预付打款失败')
  }
}
