import logger from '../utils/logger.js'
import { Request, Response } from 'express'
import { AppError, ErrorCode, HttpStatus, getErrorMessage } from '@promo/shared'
import { sendSuccess, sendError, sendPagination, sendServerError } from '../utils/response.js'
import { MAX_PAGE, MAX_PAGE_SIZE } from '../utils/pagination.js'
import { allowMemoryFallback } from '../config/env.js'
import { parseKeywordQuery, parseOrderStatusQuery, parseYmdQuery } from '../utils/orderQueryParams.js'
import { commissionSettlementService, orderService } from '../services/index.js'
import type { OrderViewer, RevokeSubmissionResult } from '../services/OrderService.js'
import type { OrderOperator } from '../services/OrderService.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail, maskPhone } from '../utils/auditDetail.js'
import { readUser, readOrderReceiptsByOrderIds } from '../data/index.js'
import type { OrderDayGroup } from '../data/order.js'
import type { OrderRow } from '../data-memory.js'

/** 交单中心日历：单次统计最大跨度（天），按月查看；超出要求前端缩小范围，避免整段历史扫描 */
const SUBMISSION_CALENDAR_MAX_DAYS = 92

/** 已收单按天折叠：单页最多返回的天数（pageSize 在该模式下语义为「每页天数」） */
const ORDER_GROUP_MAX_DAYS_PER_PAGE = 30

/**
 * 解析订单归属的用户ID（用于用户端订单操作）：
 * - user/manager/admin：归属当前登录人（req.user.id）
 * 一律以会话身份为准，忽略请求体/查询中的 userId，防止越权操作他人订单。
 */
function resolveOrderUserId(req: Request): string | undefined {
  const u = req.user
  if (!u || !u.id) return undefined
  return u.id
}

interface OrderAttribution {
  userId: string
  /** 无登录态、仅靠分享链接归因的访客单 */
  isGuestShareOrder: boolean
}

/**
 * 下单归属裁决（产品口径，必须严格保持）：
 * - 分享链接下单归属分享者：无登录态 + 有 sharerId，且分享人存在并启用
 * - 游客无分享者不生成订单：无登录态且无 sharerId 必须 401，严禁落库
 * - 登录用户/管理员按会话身份归属；经理账号禁止做单
 * 客户端传入的 userId 一律忽略，防止业绩污染。
 */
async function resolveOrderAttribution(
  currentUser: Request['user'],
  sharerId: string | undefined
): Promise<OrderAttribution> {
  if (currentUser && currentUser.id) {
    if (currentUser.role === 'manager') {
      throw new AppError(
        '经理账号不可直接做单，请使用推广人员账号下单',
        ErrorCode.FORBIDDEN,
        HttpStatus.FORBIDDEN
      )
    }
    if (currentUser.role === 'user' || currentUser.role === 'admin') {
      return { userId: currentUser.id, isGuestShareOrder: false }
    }
    throw new AppError('不支持的用户角色', ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN)
  }

  if (sharerId) {
    // 访客 + 分享链接：归属分享的推广人员（H12：分享人必须真实存在且启用）
    const sharer = await readUser(sharerId)
    if (!sharer || sharer.status !== 'active') {
      throw new AppError('分享人不存在或已失效', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }
    return { userId: sharerId, isGuestShareOrder: true }
  }

  // 游客无分享者不生成订单：显式拒绝并带上可识别的 reason
  throw new AppError(
    '请先登录后再下单',
    ErrorCode.UNAUTHORIZED,
    HttpStatus.UNAUTHORIZED,
    { reason: 'NO_ATTRIBUTION' }
  )
}

/**
 * 做单（创建订单）—— 代客下单模式
 * 验证产品存在性和状态，检查库存，扣减库存，创建订单记录
 *
 * 归属规则（业绩归属唯一且由服务端裁决）：
 * - 登录推广人员（user/admin）：userId 强制 = req.user.id（当前登录的推广人员）
 * - 访客：仅当携带 sharerId（分享链接归因）时允许，业绩归属分享的推广人员
 * - 无任何归属依据：401 拒绝，严禁生成无归属订单
 *
 * 安全设计：
 * - 严禁使用前端传来的手机号（userPhone）匹配或推断用户ID
 * - 忽略客户端传入的任何 userId，防止业绩污染
 * - 前端传来的 name/phone 是终端客户信息，仅作为 userName/userPhone 落库
 *
 * @param req - HTTP请求对象，包含产品ID、产品选项等信息
 * @param res - HTTP响应对象
 * @returns 订单信息及剩余库存
 */
/**
 * 字符串字段的写库前校验（H12：对齐数据库列宽，避免超长字段写入失败或截断）。
 * 缺省（undefined/null）视为未传；返回错误文案，通过校验返回 null。
 */
function validateStringField(value: unknown, rule: { label: string; maxLength: number }): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > rule.maxLength) return rule.label
  return null
}

/** 做单入参里需要校验的字符串字段：顺序即报错优先级，文案沿用对外口径 */
const CREATE_ORDER_STRING_FIELDS: Array<{ field: string; label: string; maxLength: number }> = [
  { field: 'sharerId', label: '分享人ID格式不正确', maxLength: 100 },
  { field: 'optionLabel', label: '产品选项过长', maxLength: 500 },
  { field: 'redirectUrl', label: '跳转链接过长', maxLength: 2000 },
  { field: 'userName', label: '客户姓名过长', maxLength: 200 }
]

/** 按规则表逐项校验，返回第一条错误文案（全部通过返回 null） */
function validateStringFields(
  body: Record<string, unknown>,
  rules: Array<{ field: string; label: string; maxLength: number }>
): string | null {
  for (const rule of rules) {
    const message = validateStringField(body[rule.field], rule)
    if (message) return message
  }
  return null
}

/**
 * 前端展示价仅用于与服务端标价比对，绝不参与金额计算；类型非法直接拒绝。
 * 未传价格视为客户端没有价格信息（访客价格被脱敏）：不做比价，按服务端标价成交。
 */
function parseExpectedPrice(raw: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return { ok: false }
  return { ok: true, value: raw }
}

/** 做单幂等键：优先取请求体，其次 Idempotency-Key 头；缺失或格式非法视为缺省 */
function parseIdempotencyKey(req: Request): string | undefined {
  const headerKey = req.headers?.['idempotency-key']
  const rawKey = req.body?.idempotencyKey ?? (Array.isArray(headerKey) ? headerKey[0] : headerKey)
  if (typeof rawKey !== 'string') return undefined
  const trimmedKey = rawKey.trim()
  if (trimmedKey.length === 0 || trimmedKey.length > 128) return undefined
  return trimmedKey
}

/** 做单成功响应体：访客未带价格时附独立提示码与登录引导，复合码合并时附合并标记 */
function buildCreateOrderSuccessData(
  result: Awaited<ReturnType<typeof orderService.createOrder>>,
  priceUnverified: boolean
): Record<string, unknown> {
  return {
    order: result.order,
    remainingStock: result.remainingStock,
    ...(priceUnverified
      ? {
          priceUnverified: true,
          priceNotice: {
            code: ErrorCode.GUEST_PRICE_UNVERIFIED,
            message: '想查看订单进度？登录一下',
            currentPrice: Number(result.order.productPrice) || 0
          }
        }
      : {}),
    // 复合码 180 秒内同客户重复提交：已合并到原订单，仍按成功返回，前端照常跳转任务链接
    ...(result.mergedByWindow ? { mergedByWindow: true } : {})
  }
}

/**
 * 做单（创建订单）—— 代客下单模式
 * 验证产品存在性和状态，检查库存，扣减库存，创建订单记录
 *
 * 归属规则（业绩归属唯一且由服务端裁决）：
 * - 登录推广人员（user/admin）：userId 强制 = req.user.id（当前登录的推广人员）
 * - 访客：仅当携带 sharerId（分享链接归因）时允许，业绩归属分享的推广人员
 * - 无任何归属依据：401 拒绝，严禁生成无归属订单
 *
 * 安全设计：
 * - 严禁使用前端传来的手机号（userPhone）匹配或推断用户ID
 * - 忽略客户端传入的任何 userId，防止业绩污染
 * - 前端传来的 name/phone 是终端客户信息，仅作为 userName/userPhone 落库
 *
 * @param req - HTTP请求对象，包含产品ID、产品选项等信息
 * @param res - HTTP响应对象
 * @returns 订单信息及剩余库存
 */
export const createOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const { productId, optionLabel, redirectUrl, userName, userPhone, sharerId } = req.body

    if (!productId) {
      return sendError(res, '缺少产品ID', 400)
    }

    const expected = parseExpectedPrice((req.body as { productPrice?: unknown })?.productPrice)
    if (!expected.ok) {
      return sendError(res, '价格参数不正确', 400)
    }
    const expectedPrice = expected.value
    // 未传价格视为客户端没有价格信息（访客价格被脱敏）：不做比价，按服务端标价成交
    const priceProvided = expectedPrice !== undefined

    // H12：对齐数据库列宽做长度/类型校验，避免超长字段写入失败或截断
    const fieldError = validateStringFields(req.body as Record<string, unknown>, CREATE_ORDER_STRING_FIELDS)
    if (fieldError) {
      return sendError(res, fieldError, 400)
    }

    // 做单幂等：优先取请求体，其次 Idempotency-Key 头
    const idempotencyKey = parseIdempotencyKey(req)

    // 归属裁决：userId 一律由服务端按登录态/分享归因生成，绝不取自请求体
    const currentUser = req.user
    const {
      userId: realUserId,
      isGuestShareOrder,
    } = await resolveOrderAttribution(currentUser, sharerId)

    const created = await orderService.createOrder({
      productId,
      userId: realUserId,
      optionLabel,
      redirectUrl,
      userName,
      userPhone,
      sharerId,
      idempotencyKey,
      expectedPrice,
    })

    // 访客未携带价格（价格被脱敏）时订单已按服务端标价成交，附上独立提示码与登录引导
    const priceUnverified = isGuestShareOrder && !priceProvided
    sendSuccess(res, buildCreateOrderSuccessData(created, priceUnverified), '做单成功')
  } catch (error) {
    // 业务错误需要保留 HTTP 语义与 details（如价格变动时指明具体产品）
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode, error.details ?? null)
      return
    }
    sendServerError(res, error, '做单失败')
  }
}

/** 订单列表筛选 DTO：数据库路径与内存降级路径共用同一份参数，避免两处复制 */
interface OrderListQuery {
  status?: string
  keyword?: string
  managedBy?: string
  onlyDuplicate: boolean
  submitted?: boolean
  received?: boolean
  reviewedStartDate?: string
  reviewedEndDate?: string
  createdStartDate?: string
  createdEndDate?: string
  submittedStartDate?: string
  submittedEndDate?: string
  receivedStartDate?: string
  receivedEndDate?: string
  orderBy?: (typeof ORDER_BY_WHITELIST)[number]
  sortOrder?: 'asc' | 'desc'
  /** 已收单按天折叠（仅在 received=1 时生效） */
  groupBy?: 'receivedDay'
  /** 收敛后的页码 */
  page: number
  /** 收敛后的单页条数 */
  pageSize: number
  /** 按天折叠时 pageSize 语义为「每页天数」，已再收敛一次 */
  effectivePageSize: number
}

/** 排序白名单：默认做单时间倒序；交单中心按交单日期筛选时可显式改为交单时间倒序 */
const ORDER_BY_WHITELIST = ['createdAt', 'submittedAt', 'receivedAt', 'userName'] as const

/** 交单/收单标记筛选（交单中心页签）：仅接受明确的 1/0/true/false，其余忽略 */
function parseBoolQuery(value: unknown): boolean | undefined {
  if (value === '1' || value === 'true') return true
  if (value === '0' || value === 'false') return false
  return undefined
}

/**
 * 解析订单列表查询参数：分页非法直接给 400 文案，其余非法值按「未传」处理。
 * 关键字去空白并截断上限，空串视为未传（通配符转义在数据层）。
 */
function parseOrderListQuery(req: Request): { ok: true; query: OrderListQuery } | { ok: false; message: string } {
  const q = req.query
  const pageNum = parseInt((q.page ?? '1') as string, 10)
  const pageSizeNum = parseInt((q.pageSize ?? '20') as string, 10)
  if (Number.isNaN(pageNum) || pageNum < 1) {
    return { ok: false, message: 'page参数无效' }
  }
  if (Number.isNaN(pageSizeNum) || pageSizeNum < 1) {
    return { ok: false, message: 'pageSize参数无效' }
  }

  const received = parseBoolQuery(q.received)
  // 已收单按天折叠：仅接受 receivedDay，且只在 received=1 时生效（其余场景按普通分页返回）
  const groupBy = q.groupBy === 'receivedDay' ? ('receivedDay' as const) : undefined
  const applyGroupBy = groupBy === 'receivedDay' && received === true ? groupBy : undefined
  // 单页条数收敛到上限，避免导出/列表类请求放大内存
  const pageSize = Math.min(pageSizeNum, MAX_PAGE_SIZE)

  return {
    ok: true,
    query: {
      status: parseOrderStatusQuery(q.status),
      keyword: parseKeywordQuery(q.keyword),
      managedBy: q.managedBy as string | undefined,
      // 「只看重单」：服务端筛选，兼容 true/1 两种传值
      onlyDuplicate: q.onlyDuplicate === 'true' || q.onlyDuplicate === '1',
      submitted: parseBoolQuery(q.submitted),
      received,
      // 日期参数：仅接受真实存在的 YYYY-MM-DD，非法值直接忽略，避免构造无意义查询
      reviewedStartDate: parseYmdQuery(q.reviewedStartDate),
      reviewedEndDate: parseYmdQuery(q.reviewedEndDate),
      createdStartDate: parseYmdQuery(q.createdStartDate),
      createdEndDate: parseYmdQuery(q.createdEndDate),
      // 交单日期：单日查看时起止传同一个值
      submittedStartDate: parseYmdQuery(q.submittedStartDate),
      submittedEndDate: parseYmdQuery(q.submittedEndDate),
      // 收单日期（已收单页签）：按收单时间归日，单日查看时起止同值
      receivedStartDate: parseYmdQuery(q.receivedStartDate),
      receivedEndDate: parseYmdQuery(q.receivedEndDate),
      orderBy: ORDER_BY_WHITELIST.find((item) => item === q.orderBy),
      sortOrder: q.sortOrder === 'asc' || q.sortOrder === 'desc' ? q.sortOrder : undefined,
      groupBy: applyGroupBy,
      // O7：页码收敛到上限，避免深分页 OFFSET 过大
      page: Math.min(pageNum, MAX_PAGE),
      pageSize,
      // 按天折叠时分页单位是天：单页天数再收敛一次，避免一次返回过多天的明细
      effectivePageSize: applyGroupBy ? Math.min(pageSize, ORDER_GROUP_MAX_DAYS_PER_PAGE) : pageSize
    }
  }
}

/** 角色可见范围：一律以登录态为准，忽略客户端传入的越权参数 */
interface OrderScope {
  userId?: string
  managerId?: string
  userPhone?: string
  teamName?: string
  /** user 角色：顺带做交单保质期惰性清理的账号 */
  lazyCleanupUserId?: string
}

/** 按登录角色收敛查询范围（P1-7：user 只查自己，manager 只查本团队，admin 不限） */
function resolveOrderScope(
  currentUser: NonNullable<Request['user']>,
  query: Request['query']
): { scope: OrderScope } | { error: string; status: number } {
  if (currentUser.role === 'admin') {
    // 管理员：可查询所有订单，支持手动筛选
    return {
      scope: {
        userId: query.userId as string | undefined,
        managerId: query.managerId as string | undefined,
        userPhone: query.userPhone as string | undefined,
        teamName: query.teamName as string | undefined
      }
    }
  }
  if (currentUser.role === 'manager') {
    // 经理：强制只查自己团队的订单，忽略客户端传入的 userId/managerId
    return { scope: { managerId: currentUser.id } }
  }
  if (currentUser.role === 'user') {
    // 普通用户：强制只查自己的订单
    return { scope: { userId: currentUser.id, lazyCleanupUserId: currentUser.id } }
  }
  return { error: '不支持的用户角色', status: 403 }
}

/** 两条取数路径（数据库 / 内存降级）共用的查询参数 */
function buildOrderListParams(query: OrderListQuery, scope: OrderScope, onlyDuplicate: boolean | undefined) {
  return {
    userId: scope.userId,
    managerId: scope.managerId,
    status: query.status,
    userPhone: scope.userPhone,
    teamName: scope.teamName,
    keyword: query.keyword,
    managedBy: query.managedBy as string,
    onlyDuplicate,
    submitted: query.submitted,
    received: query.received,
    reviewedStartDate: query.reviewedStartDate,
    reviewedEndDate: query.reviewedEndDate,
    createdStartDate: query.createdStartDate,
    createdEndDate: query.createdEndDate,
    submittedStartDate: query.submittedStartDate,
    submittedEndDate: query.submittedEndDate,
    receivedStartDate: query.receivedStartDate,
    receivedEndDate: query.receivedEndDate,
    orderBy: query.orderBy,
    sortOrder: query.orderBy === 'userName' ? query.sortOrder : undefined,
    ...(query.groupBy ? { groupBy: query.groupBy } : {}),
    page: query.page,
    pageSize: query.effectivePageSize
  }
}

interface OrderListResult {
  list: OrderRow[]
  total: number
  days?: OrderDayGroup[]
  totalDays?: number
}

/**
 * 取订单列表：数据库优先；仅非生产环境允许降级到内存数据。
 * H15：生产环境禁止把数据库失败静默降级为内存数据（与 stats.controller 口径一致），
 * 否则故障时会把过期本地数据伪装成成功返回，掩盖真实故障。
 */
async function fetchOrderList(
  query: OrderListQuery,
  scope: OrderScope,
  startedAt: number
): Promise<OrderListResult> {
  try {
    return await orderService.getOrders(buildOrderListParams(query, scope, query.onlyDuplicate))
  } catch (dbError) {
    const failureContext = {
      api: 'GET /orders',
      userId: scope.userId,
      managerId: scope.managerId,
      durationMs: Date.now() - startedAt,
      errorCode: (dbError as { code?: unknown })?.code,
      error: getErrorMessage(dbError),
    }
    if (!allowMemoryFallback()) {
      logger.error('[获取订单] 数据库查询失败，生产环境不再降级:', failureContext)
      throw dbError
    }
    logger.warn('[获取订单] 数据库查询失败，尝试降级到内存:', failureContext)
    const { getOrdersPaginated } = await import('../data-memory.js')
    return getOrdersPaginated(buildOrderListParams(query, scope, query.onlyDuplicate || undefined))
  }
}

/**
 * 列表行补充：已收单标记、佣金阶段摘要，并把补充结果同步回按天折叠的天内明细
 * （否则组内卡片会缺「已收单时间 / 佣金进度」，与扁平列表不一致）。
 */
async function enrichOrderList(
  currentUser: NonNullable<Request['user']>,
  result: OrderListResult
): Promise<void> {
  // 「已收单」角标仅用户端与管理后台可见：经理端响应不附带该字段（不依赖前端隐藏）
  if (currentUser.role !== 'manager' && result.list.length > 0) {
    try {
      const receipts = await readOrderReceiptsByOrderIds(result.list.map((order) => order.id))
      result.list = result.list.map((order) => {
        const receipt = receipts.get(order.id)
        return {
          ...order,
          received: !!receipt,
          receivedAt: receipt?.markedAt || undefined,
          receivedByName: receipt?.markedByName || '',
        }
      })
    } catch (receiptError) {
      // 标记读取失败不影响订单列表本身；此时按未标记展示
      logger.warn('[获取订单] 读取已收单标记失败:', { error: getErrorMessage(receiptError) })
    }
  }

  // 佣金阶段摘要：管理端与用户端订单列表展示预付进度；经理端不下发
  if ((currentUser.role === 'admin' || currentUser.role === 'user') && result.list.length > 0) {
    try {
      const summaries = await commissionSettlementService.getOrderSummaries(
        result.list.map((order) => order.id)
      )
      result.list = result.list.map((order) => {
        const commission = summaries.get(order.id)
        return commission ? { ...order, commission } : order
      })
    } catch (commissionError) {
      logger.warn('[获取订单] 读取佣金阶段失败:', { error: getErrorMessage(commissionError) })
    }
  }

  if (result.days && result.days.length > 0) {
    const enriched = new Map(result.list.map((order) => [order.id, order]))
    result.days = result.days.map((day) => ({
      ...day,
      orders: day.orders.map((order) => enriched.get(order.id) || order),
    }))
  }
}

/** 列表响应：按天折叠时下发 days/totalDays（分页单位是天），否则走普通分页 */
function sendOrderList(res: Response, result: OrderListResult, query: OrderListQuery): void {
  if (query.groupBy) {
    sendSuccess(res, {
      list: result.list,
      total: result.total,
      page: query.page,
      pageSize: query.effectivePageSize,
      totalPages: Math.ceil((result.totalDays || 0) / query.effectivePageSize),
      days: result.days || [],
      totalDays: result.totalDays || 0,
    }, '获取成功')
    return
  }
  sendPagination(res, result.list, result.total, query.page, query.pageSize)
}

/**
 * 获取订单列表
 * 支持分页、用户筛选、经理筛选、状态筛选和管理类型筛选
 * 使用数据库级别的分页和筛选优化性能
 *
 * 安全设计（P1-7）：
 * - user 角色：强制 userId = req.user.id，只能查自己的订单
 * - manager 角色：强制 managerId = req.user.id，只能查自己团队的订单
 * - admin 角色：无限制，可查询所有订单
 * 
 * @param req - HTTP请求对象，包含查询参数（page, pageSize, status, keyword）
 * @param res - HTTP响应对象
 * @returns 分页的订单列表和总数
 */
export const getOrders = async (req: Request, res: Response): Promise<void> => {
  const startedAt = Date.now()
  try {
    const parsed = parseOrderListQuery(req)
    if (!parsed.ok) {
      return sendError(res, parsed.message, 400)
    }
    const { query } = parsed

    // P1-7: 根据登录角色强制覆盖查询参数，防止越权访问他人订单
    const currentUser = req.user
    if (!currentUser || !currentUser.id) {
      return sendError(res, '未登录', 401)
    }
    const scoped = resolveOrderScope(currentUser, req.query)
    if ('error' in scoped) {
      return sendError(res, scoped.error, scoped.status)
    }
    const scope = scoped.scope

    // 交单保质期惰性清理：用户打开做单/佣金列表时顺带废弃超期未交单（失败不阻断列表）
    if (scope.lazyCleanupUserId) {
      try {
        await orderService.cleanupStaleUnsubmittedOrders(scope.lazyCleanupUserId)
      } catch (cleanupError) {
        logger.warn('[交单保质期] 惰性清理失败，本次跳过:', { error: getErrorMessage(cleanupError) })
      }
    }

    const result = await fetchOrderList(query, scope, startedAt)
    await enrichOrderList(currentUser, result)
    sendOrderList(res, result, query)
  } catch (error) {
    logger.error('[获取订单] 错误:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '获取失败'), 500)
  }
}

/**
 * 获取主记录被合并掉的原始订单（只读底账）
 * 权限边界：
 * - admin：全部
 * - manager：仅本团队主记录
 * - user：仅本人订单
 * 越权与不存在统一返回 404，不泄露订单存在性
 */
export const getMergedOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const currentUser = req.user
    if (!currentUser || !currentUser.id) {
      return sendError(res, '未登录', 401)
    }

    const viewer: OrderViewer = {
      id: currentUser.id,
      role: currentUser.role,
    }
    const data = await orderService.getMergedOrders(req.params.id as string, viewer)
    sendSuccess(res, data, 'success')
  } catch (error) {
    sendServerError(res, error, '获取合并记录失败')
  }
}

/**
 * 获取订单中"用户+团队名称"去重组合（管理员筛选用户下拉选项）
 */
export const getOrderUserOptions = async (_req: Request, res: Response): Promise<void> => {
  try {
    const list = await orderService.getOrderUserOptions()
    sendSuccess(res, list, 'success')
  } catch (error) {
    logger.error('[获取用户选项] 错误:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '获取失败'), 500)
  }
}

/** 订单状态文案，用于审计日志中的可读展示 */
const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  pending_payment: '待发放',
  settled: '已发放',
  rejected: '已驳回',
}

/**
 * 管理后台删除订单
 * 管理员可删除任意订单，记录操作日志
 * @param req - HTTP请求对象，包含订单ID（req.params.id）和删除原因
 * @param res - HTTP响应对象
 * @returns 删除操作结果
 */
export const adminDeleteOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const orderId = req.params.id as string
    // 操作人身份只取服务端会话，禁止信任请求体里的 adminId/adminPhone/adminName
    const { reason } = req.body

    const order = await orderService.adminDeleteOrder(orderId)

    // 日志需可定位到具体订单：写入客户、产品与金额，而不是固定字符串「订单」
    // 客户手机号落库即脱敏，避免审计日志暴露完整号码
    const customer = order.userName || (order.userPhone ? maskPhone(order.userPhone) : '') || '未知客户'
    const amount = `¥${Number(order.productPrice || 0).toFixed(2)}`
    const targetName = `${customer} · ${order.productName || '未命名产品'} · ${amount}`

    // detail 统一存结构化 JSON，前端按 summary/meta 渲染，兼容后续扩展 changes
    const detail = buildAuditDetail({
      summary: `删除订单 ${order.id}（客户：${customer}，产品：${order.productName || '-'}，金额：${amount}）`,
      meta: {
        订单号: order.id,
        客户: customer,
        客户手机号: maskPhone(order.userPhone),
        产品: order.productName || '-',
        金额: amount,
        原状态: ORDER_STATUS_LABELS[order.status] || order.status,
        所属团队: order.teamName || '-',
        // 删除守卫保证已入批/入结算的单不会被删，能删成功的单没有结算批次
        批次号: '-',
      },
    })

    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'order',
      targetId: order.id,
      targetName,
      reason: reason || '',
      detail,
    })

    sendSuccess(res, null, '删除成功')
  } catch (error) {
    sendServerError(res, error, '删除失败')
  }
}

/**
 * 用户端删除订单（软删除）
 * 验证订单归属权限，将订单移入回收站
 * @param req - HTTP请求对象，包含订单ID（req.params.id）和用户ID（req.body.userId）
 * @param res - HTTP响应对象
 * @returns 删除操作结果
 */
export const deleteUserOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    await orderService.deleteUserOrder(id, userId)

    // M3：删除动作留痕（软删除可从回收站恢复，仍需可追溯）
    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'order',
      targetId: id,
      targetName: `订单 ${id}`,
      detail: '用户将订单移入回收站（软删除）',
    })

    sendSuccess(res, null, '已移至回收站')
  } catch (error) {
    sendServerError(res, error, '删除失败')
  }
}

// ============ 用户端交单 ============

/** 单次交单/撤回的订单 ID 上限：排除式主路径在服务端展开，客户端只需传少量例外 */
const SUBMISSION_IDS_MAX = 500
/** 一键撤销单次上限：待收单整页最多 20 页 × 100 条，留足余量 */
const REVOKE_IDS_MAX = 2000
/** 交单备注最大长度（与 orders.remark 列宽一致） */
const SUBMISSION_REMARK_MAX_LENGTH = 500

/**
 * 解析订单 ID 数组：全部为非空字符串且数量不超上限才接受，否则返回 null。
 * allowEmpty=false 时（指定式/撤回）空数组也视为非法。
 */
function parseSubmissionIds(
  value: unknown,
  allowEmpty: boolean,
  max = SUBMISSION_IDS_MAX
): string[] | null {
  if (!Array.isArray(value)) return null
  if (!allowEmpty && value.length === 0) return null
  if (value.length > max) return null
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) return null
    ids.push(item.trim())
  }
  return ids
}

/**
 * 解析逐单备注：只接受「订单ID → 备注文本」的普通对象。
 * 未提交时返回 undefined（不改备注）；格式非法返回 null。
 * 空白备注视为未填写，不进入结果，避免覆盖已有备注。
 */
function parseSubmissionRemarks(value: unknown): Record<string, string> | null | undefined {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > SUBMISSION_IDS_MAX) return null
  const remarks: Record<string, string> = {}
  for (const [rawId, rawRemark] of entries) {
    if (typeof rawRemark !== 'string') return null
    const orderId = rawId.trim()
    const remark = rawRemark.trim()
    if (!orderId) return null
    if (remark.length > SUBMISSION_REMARK_MAX_LENGTH) return null
    if (remark) remarks[orderId] = remark
  }
  return remarks
}

/**
 * POST /user/orders/submit 用户交单
 * - 指定式：{ orderIds: [...] } 零星小批量
 * - 排除式：{ excludeIds: [...] } 本人全部待交单刨掉例外（主路径，可传空数组=全部交）
 * - 逐单备注：{ remarks: { 订单ID: 备注 } } 复合码订单必填（子任务名逐单不同）
 * 交单前先跑保质期惰性清理，保证「全部交单」不含刚超期的陈单。
 */
export const submitMyOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const { orderIds, excludeIds, remarks } = req.body || {}
    let parsedOrderIds: string[] | undefined
    let parsedExcludeIds: string[] | undefined
    if (orderIds !== undefined) {
      const parsed = parseSubmissionIds(orderIds, false)
      if (!parsed) {
        return sendError(res, `orderIds 必须是 1-${SUBMISSION_IDS_MAX} 个有效订单ID`, 400)
      }
      parsedOrderIds = parsed
    }
    if (excludeIds !== undefined) {
      const parsed = parseSubmissionIds(excludeIds, true)
      if (!parsed) {
        return sendError(res, `excludeIds 必须是不超过 ${SUBMISSION_IDS_MAX} 个有效订单ID`, 400)
      }
      parsedExcludeIds = parsed
    }
    if (!parsedOrderIds && !parsedExcludeIds) {
      return sendError(res, '请选择要交单的订单', 400)
    }
    const parsedRemarks = parseSubmissionRemarks(remarks)
    if (parsedRemarks === null) {
      return sendError(
        res,
        `remarks 必须是订单ID到备注文本的映射，单条备注不超过 ${SUBMISSION_REMARK_MAX_LENGTH} 字`,
        400
      )
    }

    // 清理失败直接报错：宁可本次交单失败，也不能把刚超期的陈单混进「全部交单」
    await orderService.cleanupStaleUnsubmittedOrders(userId)

    const result = await orderService.submitOrders(userId, {
      orderIds: parsedOrderIds,
      excludeIds: parsedExcludeIds,
      ...(parsedRemarks && Object.keys(parsedRemarks).length > 0 ? { remarks: parsedRemarks } : {}),
    })

    sendSuccess(
      res,
      result,
      result.submittedCount > 0 ? `已交单 ${result.submittedCount} 单` : '没有可交单的订单'
    )
  } catch (error) {
    sendServerError(res, error, '交单失败')
  }
}

/**
 * PUT /user/orders/:orderId/remark 用户保存订单备注（交单中心左滑「券商备注」）
 * 与管理端每日收单「填写备注」共用 orders.remark，允许互相覆盖和清空。
 * 仅本人待审核且未收单的订单可改：已收单后锁定，避免回溯改写对账数据。
 * 与交单接口解耦：这里只写备注，不会触发交单。
 */
export const saveMyOrderRemark = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const orderId = String(req.params.orderId || '').trim()
    if (!orderId) {
      return sendError(res, '订单ID不能为空', 400)
    }

    const rawRemark = req.body?.remark
    if (typeof rawRemark !== 'string') {
      return sendError(res, 'remark 必须是字符串', 400)
    }
    const remark = rawRemark.trim()
    if (remark.length > SUBMISSION_REMARK_MAX_LENGTH) {
      return sendError(res, `备注不能超过 ${SUBMISSION_REMARK_MAX_LENGTH} 字`, 400)
    }

    const updated = await orderService.updateUserOrderRemark(userId, orderId, remark)
    if (!updated) {
      return sendError(res, '订单不存在或已收单，无法保存备注', 404)
    }

    sendSuccess(res, { orderId, remark }, '备注已保存')
  } catch (error) {
    sendServerError(res, error, '保存备注失败')
  }
}

/**
 * POST /user/orders/unsubmit 撤回交单
 * 与一键撤销同一守卫：已收单、已审核驳回、已进佣金/结算/资金流程的单逐单跳过，
 * 并在 skippedReasons 中说明原因（已收单条数同时在 skippedReceived 里给出）。
 */
export const unsubmitMyOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const parsed = parseSubmissionIds(req.body?.orderIds, false)
    if (!parsed) {
      return sendError(res, `orderIds 必须是 1-${SUBMISSION_IDS_MAX} 个有效订单ID`, 400)
    }

    const result = await orderService.unsubmitOrders(userId, parsed)

    sendSuccess(res, result, buildSubmissionMessage({ ...result, count: result.updated }, '撤回'))
  } catch (error) {
    sendServerError(res, error, '撤回交单失败')
  }
}

/** 跳过原因文案：带条数，例如「已收单，不可撤销 2 单、已进入结算流程 1 单」 */
const describeSkippedReasons = (reasons: RevokeSubmissionResult['skippedReasons']): string =>
  reasons
    .filter((item) => item.count > 0)
    .map((item) => `${item.reason} ${item.count} 单`)
    .join('、')

/** 撤回/撤销共用文案：成功数 + 跳过数（带原因），无成功单时说明全部跳过原因 */
function buildSubmissionMessage(
  result: { count: number; skipped: number; skippedReasons: RevokeSubmissionResult['skippedReasons'] },
  verb: '撤回' | '撤销'
): string {
  const detail = describeSkippedReasons(result.skippedReasons)
  if (result.count > 0) {
    return detail
      ? `已${verb} ${result.count} 单，跳过 ${result.skipped} 单（${detail}）`
      : `已${verb} ${result.count} 单`
  }
  return detail ? `没有可${verb}的订单（${detail}）` : `没有可${verb}的订单`
}

/**
 * POST /user/orders/revoke 一键撤销交单（待收单页签整页回退待交单）
 * 只撤销已交单且未收单的订单；未交单 / 已收单 / 已进入佣金、结算、审核流程的订单
 * 逐单跳过并在 skippedReasons 中说明原因，涉及资金的数据不动。
 * 整批在数据层一次事务内落库，重复点击幂等（成功数为 0，全部按未交单跳过）。
 */
export const revokeMyOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const parsed = parseSubmissionIds(req.body?.orderIds, false, REVOKE_IDS_MAX)
    if (!parsed) {
      return sendError(res, `orderIds 必须是 1-${REVOKE_IDS_MAX} 个有效订单ID`, 400)
    }

    const result = await orderService.revokeAllSubmittedOrders(userId, parsed)
    sendSuccess(res, result, buildSubmissionMessage({ ...result, count: result.revoked }, '撤销'))
  } catch (error) {
    sendServerError(res, error, '撤销交单失败')
  }
}

/**
 * GET /user/orders/submission-summary 交单中心汇总计数
 * 底部菜单角标与页签计数共用；先跑惰性清理保证计数不含超期陈单（清理失败不阻断计数）。
 */
export const getMySubmissionSummary = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    try {
      await orderService.cleanupStaleUnsubmittedOrders(userId)
    } catch (cleanupError) {
      logger.warn('[交单保质期] 惰性清理失败，本次跳过:', { error: getErrorMessage(cleanupError) })
    }

    const summary = await orderService.getSubmissionSummary(userId)
    sendSuccess(res, summary, '获取成功')
  } catch (error) {
    sendServerError(res, error, '获取交单汇总失败')
  }
}

/**
 * GET /user/orders/submission-calendar 交单中心日历按天单量
 *
 * 参数：tab=pendingReceipt|received，start/end=YYYY-MM-DD（自然日闭区间，含首尾）。
 * 口径：待收单按交单时间 submittedAt 归日；已收单按收单时间 receivedAt（receipts.markedAt）归日；
 * 两者都只统计当前登录用户自己的订单（会话身份，忽略外部 userId）。
 * 范围：单次跨度不超过 92 天，前端按月窗口按需拉取，避免一次扫描全部历史。
 * 返回：只包含有单的日期，0 单日期不返回，前端据此决定是否画角标。
 */
export const getMySubmissionCalendar = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const tab = req.query.tab === 'pendingReceipt' || req.query.tab === 'received'
      ? req.query.tab
      : null
    if (!tab) {
      return sendError(res, 'tab 必须是 pendingReceipt 或 received', 400)
    }

    const start = parseYmdQuery(req.query.start)
    const end = parseYmdQuery(req.query.end)
    if (!start || !end) {
      return sendError(res, 'start / end 必须是 YYYY-MM-DD', 400)
    }
    if (start > end) {
      return sendError(res, 'start 不能晚于 end', 400)
    }

    const spanDays = Math.round(
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000
    ) + 1
    if (spanDays > SUBMISSION_CALENDAR_MAX_DAYS) {
      return sendError(res, `统计跨度不能超过 ${SUBMISSION_CALENDAR_MAX_DAYS} 天，请按月查看`, 400)
    }

    const days = await orderService.getSubmissionCalendarCounts({ userId, tab, start, end })
    sendSuccess(res, { tab, start, end, days }, '获取成功')
  } catch (error) {
    sendServerError(res, error, '获取日历统计失败')
  }
}

/**
 * 获取用户已删除的订单（回收站）
 * 仅返回当前登录用户的回收站订单
 */
export const getDeletedOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }
    const orders = await orderService.getDeletedOrders(userId)
    sendSuccess(res, orders)
  } catch (error) {
    sendServerError(res, error, '获取失败')
  }
}

/**
 * 恢复订单（从回收站找回）
 */
export const restoreUserOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    await orderService.restoreOrder(id, userId)

    sendSuccess(res, null, '恢复成功')
  } catch (error) {
    sendServerError(res, error, '恢复失败')
  }
}

/**
 * 永久删除订单（物理删除，不可恢复）
 * 仅允许订单归属人删除其回收站中的订单，身份以登录态为准
 */
export const purgeUserOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string
    const userId = resolveOrderUserId(req)
    if (!userId) {
      return sendError(res, '未登录或会话已过期', 401)
    }

    const order = await orderService.purgeOrder(id, userId)

    // M3：物理删除不可恢复，删完库里再无痕迹，留痕必须自带客户/产品/金额（与后台删单同一结构）
    const customer = order.userName || (order.userPhone ? maskPhone(order.userPhone) : '') || '未知客户'
    const amount = `¥${Number(order.productPrice || 0).toFixed(2)}`

    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'order',
      targetId: id,
      targetName: `${customer} · ${order.productName || '未命名产品'} · ${amount}`,
      detail: buildAuditDetail({
        summary: `用户永久删除回收站订单 ${order.id}（客户：${customer}，产品：${order.productName || '-'}，金额：${amount}）`,
        meta: {
          订单号: order.id,
          客户: customer,
          客户手机号: maskPhone(order.userPhone),
          产品: order.productName || '-',
          金额: amount,
          原状态: ORDER_STATUS_LABELS[order.status] || order.status,
          所属团队: order.teamName || '-',
          删除方式: '用户自助永久删除（物理删除，不可恢复）',
        },
      }),
    })

    sendSuccess(res, null, '已永久删除')
  } catch (error) {
    sendServerError(res, error, '删除失败')
  }
}

/**
 * 提交资金号
 * 用户为订单提交资金账户信息，用于资金追踪。userId 以登录态为准。
 */
export const submitFundAccount = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = resolveOrderUserId(req)
    const { orderId, fundAccount } = req.body

    if (!userId || !orderId || !fundAccount) {
      return sendError(res, '缺少必要参数', 400)
    }

    await orderService.submitFundAccount(orderId, userId, fundAccount)

    sendSuccess(res, null, '提交成功')
  } catch (error) {
    sendServerError(res, error, '提交失败')
  }
}

/**
 * 订单审核（通过/驳回）
 * 渠道经理审核订单，决定是否通过或驳回
 * @param req - HTTP请求对象，包含订单ID（req.params.id）和审核参数（action, reason）
 * @param res - HTTP响应对象
 * @returns 审核结果
 */
/** 请求 UA：真实请求走 req.get，测试/内部调用回落到原始 header */
function requestUserAgent(req: Request): string {
  if (typeof req.get === 'function') return req.get('user-agent') || ''
  return String(req.headers?.['user-agent'] || '')
}

/** 审核操作人：身份只取服务端会话，IP/UA 仅用于审计追溯 */
function reviewOperatorOf(req: Request): { operator?: OrderOperator } {
  if (!req.user) return {}
  return {
    operator: {
      id: req.user.id,
      role: req.user.role,
      name: req.user.nickname || req.user.phone || '',
      ip: req.ip || '',
      userAgent: requestUserAgent(req)
    }
  }
}

/** M3：资金相关动作必须留审计轨迹（谁、何时、对哪一单、批/驳原因） */
async function logReviewOperation(
  req: Request,
  order: Awaited<ReturnType<typeof orderService.reviewOrder>>,
  action: 'approve' | 'reject',
  reason: string | undefined
): Promise<void> {
  const customer = order.userName || (order.userPhone ? maskPhone(order.userPhone) : '') || '未知客户'
  const amount = `¥${Number(order.productPrice || 0).toFixed(2)}`
  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'order',
    targetId: order.id,
    targetName: `${customer} · ${order.productName || '未命名产品'} · ${amount}`,
    reason: action === 'reject' ? (reason || '推广无效') : '',
    detail: buildAuditDetail({
      summary: `${action === 'approve' ? '审核通过' : '订单驳回'} ${order.id}`,
      meta: {
        订单号: order.id,
        客户: customer,
        产品: order.productName || '-',
        金额: amount,
        审核结果: action === 'approve' ? '通过' : '驳回',
        ...(action === 'reject' ? { 驳回原因: reason || '推广无效' } : {}),
      },
    }),
  })
}

/**
 * 审核失败响应：M1 的 409 需要把冲突订单摘要一并返回，让前端据此二次确认。
 * 安全：只有数字且落在合法 HTTP 范围的 code 才透传；
 * 数据库错误的 code 是 ER_* 字符串，必须走统一的 500 脱敏分支。
 */
function sendReviewFailure(res: Response, error: unknown): void {
  const err = error as { code?: unknown; data?: unknown }
  if (typeof err.code === 'number' && err.code >= 400 && err.code <= 599) {
    sendError(res, getErrorMessage(error, '审核失败'), err.code, undefined, err.data ?? null)
    return
  }
  sendServerError(res, error, '审核失败')
}

export const reviewOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const orderId = req.params.id as string
    const { action, reason } = req.body

    if (!action || (action !== 'approve' && action !== 'reject')) {
      return sendError(res, '无效的审核操作', 400)
    }

    // 归属校验：经理只能操作本团队订单（service 层依据 operator 判定）
    const order = await orderService.reviewOrder(orderId, {
      action,
      reason,
      // M1：前端人工确认重单后带 force=true 重发
      force: req.body?.force === true,
      ...reviewOperatorOf(req),
    })

    await logReviewOperation(req, order, action, reason)

    sendSuccess(res, null, action === 'approve' ? '审核通过' : '已驳回')
  } catch (error) {
    sendReviewFailure(res, error)
  }
}

/**
 * 更新订单团队名称
 * 管理员可手动修改订单的团队名称
 * @param req - HTTP请求对象，包含订单ID（req.params.id）和团队名称（req.body.teamName）
 * @param res - HTTP响应对象
 * @returns 更新结果
 */
export const updateOrderTeamName = async (req: Request, res: Response): Promise<void> => {
  try {
    const orderId = req.params.id as string
    const { teamName } = req.body

    const order = await orderService.updateOrderTeamName(orderId, teamName)

    // 记录团队名称变更：旧值来自更新前的订单快照
    const customer = order.userName || (order.userPhone ? maskPhone(order.userPhone) : '') || '未知客户'
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: order.id,
      targetName: `${customer} · ${order.productName || '未命名产品'}`,
      detail: buildAuditDetail({
        summary: `订单团队名称：${order.teamName || '-'} → ${teamName || '-'}`,
        meta: {
          订单号: order.id,
          客户: customer,
          产品: order.productName || '-',
        },
        changes: [
          { field: 'teamName', label: '团队名称', from: order.teamName, to: teamName },
        ],
      }),
    })

    sendSuccess(res, null, '团队名称更新成功')
  } catch (error) {
    sendServerError(res, error, '更新失败')
  }
}
