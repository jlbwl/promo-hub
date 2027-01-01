/**
 * OrderService - 订单业务逻辑层
 * 负责处理订单相关的所有业务逻辑，包括创建订单、审核、删除、恢复等
 */
import { randomUUID } from 'node:crypto'
import type { ResultSetHeader } from 'mysql2/promise'
import { injectable } from 'tsyringe'
import { CacheKeys, getCacheService as getGlobalCacheService } from './cache/index.js'
import { buildFirstApprovedPayload, writeEventTx } from './eventOutbox.js'
import logger from '../utils/logger.js'
import {
  readUser,
  readOrder,
  readDeletedOrders,
  restoreOrder,
  purgeOrderTx,
  updateOrder,
  insertOrder,
  deleteOrder,
  getOrdersPaginated,
  readOrderUserOptions,
  readProduct,
  readManager,
  readCommissionByOrderId,
  applyOrderReview,
  findDuplicateOrder,
  findPendingOrderByDedupeKey,
  findRecentOrderForCompoundWindow,
  incrementOrderMergedCount,
  applyOrderMerge,
  restoreOrderStockTx,
  readMergedOrders,
  insertCommissionSnapshotTx,
  completeOrderTx,
  rejectOrderSettlementTx,
  markOrdersSubmitted,
  softDeleteStaleUnsubmittedOrders,
  readSubmissionSummary,
  readSubmissionCalendarCounts,
  saveUserOrderRemark,
  readOrdersForRevoke,
  revokeSubmittedOrdersTx,
  readOrderReceiptsByOrderIds,
  type OrderUserOption,
  type RevokeCandidateRow,
} from '../data/index.js'
import type { OrderRow } from '../data-memory.js'
import { buildOrderDedupeKey } from '../utils/orderDedupe.js'
import { maskPhone } from '../utils/phone.js'
import { buildCommissionSnapshot } from '../utils/commissionSnapshot.js'
import { resolveChannelPriceCents } from '../utils/channelPrice.js'
import { isUnlimitedStock, UNLIMITED_STOCK } from '../utils/stock.js'
import {
  OPTION_QUOTA_OCCUPYING_STATUSES,
  parseOptionLimit,
} from '../utils/optionQuota.js'
import { validatePlainText } from '../utils/textInput.js'
import { withTransaction } from '../db.js'
import { deserialize } from '../data/utils.js'
import { AppError, ErrorCode, HttpStatus, formatDeletionBlockers, throwNotFound, throwBadRequest, throwForbidden, CommissionStatus } from '@promo/shared'
import type { DeletionBlocker, MergedOrderDetail, MergedOrderDetailResult, Product, ProductOption } from '@promo/shared'
import { getOrderDeletionBlockers, ORDER_FINANCIAL_REFERENCES } from './DeletionGuardService.js'
import { productTeamScopeService } from './ProductTeamScopeService.js'
import { formatMySQLDateTime } from '../data/utils.js'
import { LockTimeoutError, withRedisLock } from '../utils/redisLock.js'

// 同一去重键的下单串行执行（2.1：改为 Redis 跨进程锁，Redis 不可用时降级为进程内）
async function withOrderDedupeLock<T>(
  key: string,
  task: () => Promise<T>,
  options: { failOnTimeout?: boolean } = {}
): Promise<T> {
  try {
    return await withRedisLock(`order:dedupe:${key}`, task, {
      ttlSeconds: 15,
      failOnTimeout: options.failOnTimeout,
    })
  } catch (error) {
    if (!(error instanceof LockTimeoutError)) throw error
    throw new AppError(
      '相同复合码订单正在提交，请稍后重试',
      ErrorCode.CONFLICT,
      HttpStatus.CONFLICT,
      { reason: 'ORDER_COMPOUND_BUSY' }
    )
  }
}

// MySQL 唯一索引冲突（orders.dedupeKey）：并发下单时由数据库兜底
function isDuplicateOrderKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number }
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062
}

type TxConn = Parameters<Parameters<typeof withTransaction>[0]>[0]

/** 产品有选项时，做单必须选择真实存在的选项；重复名称按同一选项处理 */
function assertOptionLabelValid(options: ProductOption[] | undefined, optionLabel: string): void {
  if (!options || options.length === 0) return
  if (!optionLabel) {
    throwBadRequest('请选择产品选项')
  }
  if (!options.some((opt) => (opt.label || '').trim() === optionLabel)) {
    throwBadRequest('产品选项不存在，请刷新后重试')
  }
}

/**
 * 选项「提交后跳转」是做单任务的唯一落地链接，服务端以产品配置为准（不信任请求体）。
 * 为空说明经理还在上架产品：拒绝落单，避免产生「有订单、无任务链接」的脏数据。
 * 例外：选项配了小程序码图（scanImageUrl）时，做单提交后展示该图由用户长按识别，
 * 同样算有效做单入口，不拦。
 * 调用点必须在库存扣减与插单之前，拒绝时不消耗库存、不写订单。
 * 无选项产品没有选项级跳转配置，保持原有行为（做单后不跳转）。
 */
function assertOptionRedirectConfigured(
  options: ProductOption[] | undefined,
  optionConfig: ProductOption | undefined,
  optionLabel: string
): void {
  if (!options || options.length === 0) return
  const configured = (optionConfig?.redirectUrl || '').replace(/`/g, '').trim()
  if (configured) return
  const scanEntry = String(optionConfig?.scanImageUrl ?? '').trim()
  if (scanEntry) return
  throw new AppError(
    '产品经理正在上架产品，请稍后再试',
    ErrorCode.PRODUCT_REDIRECT_PENDING,
    HttpStatus.CONFLICT,
    { reason: 'PRODUCT_REDIRECT_PENDING', optionLabel }
  )
}

/**
 * 解析该选项的限量：同名选项若配置不同，取最严格（最小）的限制，避免重复名称绕过额度。
 * 空值/历史自由文本视为不限量。
 */
function resolveOptionLimit(options: ProductOption[] | undefined, optionLabel: string): number | undefined {
  const limits = (options || [])
    .filter((opt) => (opt.label || '').trim() === optionLabel)
    .map((opt) => parseOptionLimit(opt.limit))
    .filter((value): value is number => value !== undefined)
  return limits.length > 0 ? Math.min(...limits) : undefined
}

/**
 * 事务内锁定产品行后校验选项额度：同一产品的做单串行，避免先查后插的并发超卖。
 * 统计口径：待审核/已通过/待发放/已结算占用；驳回、删除、合并单不占用。
 */
async function assertOptionQuotaTx(
  conn: TxConn,
  productId: string,
  optionLabel: string
): Promise<void> {
  const [rows] = await conn.query('SELECT options FROM products WHERE id = ? FOR UPDATE', [productId])
  const lockedOptions = deserialize<ProductOption>(
    (rows as Array<{ options?: unknown }>)[0]?.options
  )
  assertOptionLabelValid(lockedOptions, optionLabel)

  const limit = resolveOptionLimit(lockedOptions, optionLabel)
  if (limit === undefined) return

  const placeholders = OPTION_QUOTA_OCCUPYING_STATUSES.map(() => '?').join(',')
  const [countRows] = await conn.query(
    `SELECT COUNT(1) AS count FROM orders
     WHERE productId = ? AND optionLabel = ? AND deleted = 0
       AND status IN (${placeholders})`,
    [productId, optionLabel, ...OPTION_QUOTA_OCCUPYING_STATUSES]
  )
  const used = Number((countRows as Array<{ count?: number | string }>)[0]?.count || 0)
  if (used < limit) return

  throw new AppError(
    `该选项已限量（限 ${limit} 单）`,
    ErrorCode.OPTION_LIMIT_REACHED,
    HttpStatus.CONFLICT,
    {
      reason: 'OPTION_LIMIT_REACHED',
      productId,
      optionLabel,
      limit,
      used,
    }
  )
}

/**
 * 驳回/删除/恢复会改变选项已占用量，尽力失效产品详情缓存；
 * 失败只记日志，不影响订单主流程。
 */
async function invalidateProductQuotaCache(productId?: string): Promise<void> {
  if (!productId) return
  try {
    const cacheService = getGlobalCacheService()
    await cacheService.delete(CacheKeys.PRODUCT_DETAIL(productId))
    await cacheService.deletePattern('product:list:*')
  } catch (cacheError) {
    logger.warn('[订单] 产品额度缓存失效失败:', { productId, error: (cacheError as Error).message })
  }
}

export interface OrderListParams {
  page?: number
  pageSize?: number
  userId?: string
  managerId?: string
  status?: string
  userPhone?: string
  teamName?: string
  keyword?: string
  managedBy?: string
  onlyDuplicate?: boolean
  /** 交单标记筛选（交单中心页签）：true=仅已交单，false=仅未交单 */
  submitted?: boolean
  /** 收单标记筛选（交单中心待收单/已收单页签）：true=仅已收单，false=仅未收单 */
  received?: boolean
  /** 审核日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  reviewedStartDate?: string
  reviewedEndDate?: string
  /** 做单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  createdStartDate?: string
  createdEndDate?: string
  /** 交单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai）；单日查看时起止同值 */
  submittedStartDate?: string
  submittedEndDate?: string
  /** 收单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai）：已收单页签按收单时间筛选 */
  receivedStartDate?: string
  receivedEndDate?: string
  /** 列表排序字段（白名单）：默认 createdAt 倒序，交单日期场景用 submittedAt 倒序，userName 按客户姓名排序 */
  orderBy?: 'createdAt' | 'submittedAt' | 'receivedAt' | 'userName'
  /** 仅 orderBy=userName 时生效的排序方向 */
  sortOrder?: 'asc' | 'desc'
  /** 分组维度：receivedDay=已收单按收单自然日折叠（仅 received=true 生效，page/pageSize 以天为单位） */
  groupBy?: 'receivedDay'
}

export interface OrderCreateData {
  productId: string
  userId?: string
  optionLabel?: string
  redirectUrl?: string
  userName?: string
  userPhone?: string
  sharerId?: string
  /** 幂等键：同一用户 + 同一键在有效期内只创建一单；缺省时保持原有行为 */
  idempotencyKey?: string
  /**
   * 前端展示价，仅用于与服务端标价比对，不参与金额计算。
   * 缺省时视为客户端无价格信息（如价格脱敏的访客分享单、旧客户端），
   * 跳过比对并按服务端标价成交。
   */
  expectedPrice?: number
}

// ============ 用户端交单 ============

/** 交单保质期（天）：待审核订单超期未交单将被惰性清理进回收站 */
export const SUBMISSION_STALE_DAYS = 3

export interface OrderSubmissionGroup {
  productName: string
  optionLabel: string
  count: number
}

export interface OrderSubmissionResult {
  submittedCount: number
  groups: OrderSubmissionGroup[]
}

/** 一键撤销的跳过归类：同一原因合并计数，前端直接展示，可追溯到具体订单 */
export interface RevokeSkippedReason {
  reason: string
  count: number
  orderIds: string[]
}

/** 一键撤销结果：成功数 + 跳过数 + 按原因分组的跳过明细 */
export interface RevokeSubmissionResult {
  revoked: number
  skipped: number
  skippedReasons: RevokeSkippedReason[]
}

/**
 * 撤回交单结果：与一键撤销同一守卫，只是入口与动词不同。
 * updated 为实际撤回条数；skippedReceived 单独给出「已收单不可撤回」的条数（接口提示在用）。
 */
export interface UnsubmitResult {
  updated: number
  skippedReceived: number
  skipped: number
  skippedReasons: RevokeSkippedReason[]
}

/**
 * 资金/审核类阻断标签 → 面向用户的跳过原因。
 * 标签来自删单守卫（DeletionGuardService），同类合并，不把表名直接抛给用户。
 */
const FLOW_SKIP_REASON: Record<string, string> = {
  佣金记录: '已进入佣金流程',
  佣金结算: '已进入佣金流程',
  佣金结算操作: '已进入佣金流程',
  佣金结算凭证: '已进入佣金流程',
  结算明细: '已进入结算流程',
  团队尾款明细: '已进入结算流程',
  退款记录: '已进入退款流程',
  预付退款任务: '已进入退款流程',
  已进入结算流程: '已进入结算流程',
  已审核驳回: '已审核驳回',
  已作为重复单并入主记录: '已并入主记录',
  已有审核记录: '已有审核记录',
  收单记录: '已收单，不可撤销',
}

/** 多个阻断合并成一句跳过原因（去重保序），未知标签收敛到统一口径 */
function describeFlowBlockers(blockers: DeletionBlocker[]): string {
  const reasons = blockers.map((blocker) => FLOW_SKIP_REASON[blocker.label] || '已进入佣金/结算/审核流程')
  return [...new Set(reasons)].join('、')
}

/** 审核/结算操作者范围：经理只能操作本团队订单，管理员不受限 */
export interface OrderOperator {
  id: string
  role: 'admin' | 'manager' | 'user'
  /** 审计用展示名与请求上下文，可选（缺省时留空） */
  name?: string
  ip?: string
  userAgent?: string
}

/** 合并底账查询者身份：按角色收紧数据边界，越权统一按不存在处理 */
export interface OrderViewer {
  id: string
  role: 'admin' | 'manager' | 'user'
}

export interface OrderReviewParams {
  action: 'approve' | 'reject'
  reason?: string
  operator?: OrderOperator
  /** M1：人工确认重单后强制审核，默认 false 时命中重单返回 409 */
  force?: boolean
}

export interface OrderService {
  getOrders(params: OrderListParams): Promise<{ list: OrderRow[]; total: number }>

  getOrderUserOptions(): Promise<OrderUserOption[]>

  getMergedOrders(masterId: string, viewer: OrderViewer): Promise<MergedOrderDetailResult>

  createOrder(orderData: OrderCreateData): Promise<{ order: OrderRow; remainingStock: number; mergedByWindow?: boolean }>

  adminDeleteOrder(orderId: string): Promise<OrderRow>

  deleteUserOrder(orderId: string, userId: string): Promise<void>

  getDeletedOrders(userId: string): Promise<OrderRow[]>

  restoreOrder(orderId: string, userId: string): Promise<void>

  /** 返回被销毁的订单行：物理删除后数据不复存在，审计留痕只能取删除前的快照 */
  purgeOrder(orderId: string, userId: string): Promise<OrderRow>

  submitFundAccount(orderId: string, userId: string, fundAccount: string): Promise<void>

  /** 交单保质期惰性清理：超期未交单的待审核订单软删进回收站，返回清理数量 */
  cleanupStaleUnsubmittedOrders(userId?: string): Promise<number>

  /**
   * 用户交单：指定式（orderIds）或排除式（excludeIds），返回实际交单数与按产品分组计数。
   * remarks 为逐单备注（key=订单ID），复合码订单必须在提交时带备注。
   */
  submitOrders(
    userId: string,
    input: { orderIds?: string[]; excludeIds?: string[]; remarks?: Record<string, string> }
  ): Promise<OrderSubmissionResult>

  /** 用户保存订单备注（交单中心复合码逐单备注）：仅本人待审核且未交单的订单可改 */
  updateUserOrderRemark(userId: string, orderId: string, remark: string): Promise<boolean>

  /**
   * 撤回交单（单条/批量）：与一键撤销走同一套守卫——已收单、已审核驳回、
   * 已进佣金/结算/资金流程的单一律不撤回，逐单归类跳过原因。
   */
  unsubmitOrders(userId: string, orderIds: string[]): Promise<UnsubmitResult>

  /**
   * 一键撤销（待收单整页回退待交单）：只撤销已交单且未收单的订单，
   * 未交单 / 已收单 / 已进入佣金、结算、审核流程的订单逐单跳过并返回原因。
   */
  revokeAllSubmittedOrders(userId: string, orderIds: string[]): Promise<RevokeSubmissionResult>

  /** 交单中心汇总计数：未交单 / 待收单 / 已收单 */
  getSubmissionSummary(userId: string): Promise<{ unsubmitted: number; pendingReceipt: number; received: number }>

  /**
   * 交单中心日历按天单量：只统计本人、指定页签口径与自然日闭区间，
   * 只返回有单的日期，供日期选择器展示角标。
   */
  getSubmissionCalendarCounts(params: {
    userId: string
    tab: 'pendingReceipt' | 'received'
    start: string
    end: string
  }): Promise<Array<{ date: string; count: number }>>

  reviewOrder(orderId: string, params: OrderReviewParams): Promise<OrderRow>

  updateOrderTeamName(orderId: string, teamName: string): Promise<OrderRow>
}

/**
 * 校验订单操作权限：经理只能审核/结算归属本团队的订单，管理员不受限
 * 防止经理通过订单 ID 越权操作其他团队的订单
 */
function assertOperatorCanHandle(order: OrderRow, operator?: OrderOperator): void {
  if (operator?.role === 'manager' && order.managerId !== operator.id) {
    throwForbidden('无权操作该订单')
  }
}

/**
 * P1-1：按「下单时是否真实扣减过库存」判定回补对象，不用当前库存推断。
 * 历史订单没有 stockDeducted（NULL），按产品是否限量兼容判定；
 * 不限量商品（-1/NULL）从未扣减，不回补，避免 -1 → 0 漂移。
 */
function resolveStockRestoreProductId(order: OrderRow, product: Product | null): string | undefined {
  const deductedFlag = order.stockDeducted
  const shouldRestore =
    deductedFlag === 1 || deductedFlag === true
      ? true
      : deductedFlag === 0 || deductedFlag === false
        ? false
        : !!product && !isUnlimitedStock(product.stock)
  return shouldRestore && product ? product.id : undefined
}

/** 单个订单的不可删除原因清单：判定口径集中在 DeletionGuardService，避免后台删单与用户端各写一份 */
async function findOrderDeletionBlockers(order: OrderRow): Promise<DeletionBlocker[]> {
  return (await getOrderDeletionBlockers([order])).get(order.id) ?? []
}

// P3-2：对账字段长度上限（orders.fundAccount/teamName 列均为 varchar(200)，
// 资金账号按业务实际形态收得更紧，避免异常超长内容进入对账导出）
const FUND_ACCOUNT_MAX_LENGTH = 64
const ORDER_TEAM_NAME_MAX_LENGTH = 200

/**
 * 做单幂等缓存：覆盖超时重试、返回上一页重提、弱网重复点击的短窗口。
 * 2.1：结果写入 Redis（TTL 10 分钟）+ Redis 锁串行，多进程 / 滚动发布共享。
 * 无 Redis 时 CacheService 自动降级为进程内 Map。
 */
const ORDER_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000
const ORDER_IDEMPOTENCY_TTL_SECONDS = ORDER_IDEMPOTENCY_TTL_MS / 1000
/** 复合码订单同账号 + 同产品 + 同选项的防重复窗口（秒） */
const COMPOUND_CODE_WINDOW_SECONDS = 180
interface OrderCreateResult {
  order: OrderRow
  remainingStock: number
}

const ORDER_CREATE_STATUSES = new Set(['pending', 'approved', 'rejected', 'pending_payment', 'settled', 'merged'])

function toCachedOrderCreateResult(value: unknown): OrderCreateResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const result = value as Record<string, unknown>
  const order = result.order
  if (!order || typeof order !== 'object' || Array.isArray(order)) return null
  const row = order as Record<string, unknown>
  for (const field of ['id', 'productId', 'userId', 'managerId', 'productName', 'createdAt']) {
    if (typeof row[field] !== 'string') return null
  }
  if (!row.id || typeof row.status !== 'string' || !ORDER_CREATE_STATUSES.has(row.status)) return null
  if (typeof row.productPrice !== 'number' || !Number.isFinite(row.productPrice)) return null
  if (typeof result.remainingStock !== 'number' || !Number.isFinite(result.remainingStock)) return null
  return value as unknown as OrderCreateResult
}

/** 订单业务状态（merged 为重复单合并后的只读底账状态） */
export type OrderStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'pending_payment'
  | 'settled'
  | 'merged'

/** 会改变订单状态的动作（发放统一由结算批次完成，不再有逐笔结算动作） */
export type OrderTransitionAction = 'approve' | 'reject'

/**
 * R8：订单状态流转唯一事实来源。
 * 任何审核动作只允许按此表校验，禁止再在业务代码里散落写 from 状态字面量。
 */
export const ALLOWED_TRANSITIONS: Record<
  OrderTransitionAction,
  { from: OrderStatus; to: OrderStatus }
> = {
  approve: { from: 'pending', to: 'approved' },
  reject: { from: 'pending', to: 'rejected' },
}

/** 当前状态不允许该流转时的对外提示（与改造前逐字一致） */
const TRANSITION_REJECT_MESSAGES: Record<OrderTransitionAction, string> = {
  approve: '该订单已审核',
  reject: '该订单已审核',
}

/**
 * 校验订单状态是否允许执行该流转，不允许时按既有文案抛出 400。
 * @param invalidActionMessage 传入非法 action（绕过 controller 校验）时的提示
 */
function assertTransitionAllowed(
  action: OrderTransitionAction,
  currentStatus: string,
  invalidActionMessage: string
): { from: OrderStatus; to: OrderStatus } {
  const transition = ALLOWED_TRANSITIONS[action]
  if (!transition) {
    throwBadRequest(invalidActionMessage)
  }
  if (currentStatus !== transition.from) {
    throwBadRequest(TRANSITION_REJECT_MESSAGES[action])
  }
  return transition
}

@injectable()
export class OrderServiceImpl implements OrderService {
  async getOrders(params: OrderListParams) {
    const { page = 1, pageSize = 20, userId, managerId, status, userPhone, teamName, keyword, managedBy, onlyDuplicate, submitted, received, reviewedStartDate, reviewedEndDate, createdStartDate, createdEndDate, submittedStartDate, submittedEndDate, receivedStartDate, receivedEndDate, orderBy, sortOrder, groupBy } = params
    const result = await getOrdersPaginated({
      page, pageSize, userId, managerId, status, userPhone, teamName, keyword, managedBy,
      // 仅在开启筛选时传参，保持既有调用方断言对象不变
      ...(reviewedStartDate ? { reviewedStartDate } : {}),
      ...(reviewedEndDate ? { reviewedEndDate } : {}),
      ...(createdStartDate ? { createdStartDate } : {}),
      ...(createdEndDate ? { createdEndDate } : {}),
      ...(submittedStartDate ? { submittedStartDate } : {}),
      ...(submittedEndDate ? { submittedEndDate } : {}),
      ...(receivedStartDate ? { receivedStartDate } : {}),
      ...(receivedEndDate ? { receivedEndDate } : {}),
      ...(orderBy ? { orderBy } : {}),
      ...(orderBy === 'userName' && sortOrder ? { sortOrder } : {}),
      ...(groupBy ? { groupBy } : {}),
      ...(onlyDuplicate ? { onlyDuplicate: true } : {}),
      ...(submitted !== undefined ? { submitted } : {}),
      ...(received !== undefined ? { received } : {}),
    })
    // B5：列表默认脱敏，完整号码只在订单详情按角色提供
    const maskRow = <T extends { userPhone?: string }>(row: T): T => ({
      ...row,
      userPhone: row.userPhone ? maskPhone(row.userPhone) : row.userPhone,
    })
    return {
      ...result,
      list: result.list.map(maskRow),
      // 按天折叠时天内明细与 list 同一份数据，脱敏口径必须一致
      ...(result.days ? { days: result.days.map((day) => ({ ...day, orders: day.orders.map(maskRow) })) } : {}),
    }
  }

  async getOrderUserOptions() {
    return await readOrderUserOptions()
  }

  /**
   * 主记录合并底账（只读）：返回主记录 + 被该主记录合并掉的原始订单，
   * 主记录置顶（role=master），便于界面标明哪条最终生效、哪条被并掉
   * 权限按角色收紧，越权与不存在统一返回 404，避免泄露订单存在性
   */
  async getMergedOrders(masterId: string, viewer: OrderViewer): Promise<MergedOrderDetailResult> {
    const master = await readOrder(masterId)
    if (!master || master.status === 'merged') {
      throwNotFound('订单不存在')
    }

    const canView =
      viewer.role === 'admin' ||
      (viewer.role === 'manager' && master.managerId === viewer.id) ||
      (viewer.role === 'user' && master.userId === viewer.id)
    if (!canView) {
      throwNotFound('订单不存在')
    }

    const rows = await readMergedOrders(masterId)
    const masterCommission = await readCommissionByOrderId(masterId)

    // 主记录置顶：它是最终保留、参与审核的那条；其后按时间升序排列被合并的重复提交
    const list: MergedOrderDetail[] = [
      {
        id: master.id,
        role: 'master',
        createdAt: master.createdAt,
        source: master.employeeId ? 'manager' : 'user',
        // 主记录展示其当前状态（待审核/已通过等），即最终生效状态
        originalStatus: master.status,
        productName: master.productName || '',
        optionLabel: master.optionLabel || undefined,
        userName: master.userName || undefined,
        userPhone: master.userPhone || undefined,
        commissionAmount: masterCommission ? Number(masterCommission.amount) || 0 : null,
      },
      ...rows.map((row): MergedOrderDetail => ({
        id: row.id,
        role: 'merged',
        createdAt: row.createdAt,
        source: row.employeeId ? 'manager' : 'user',
        // 合并范围仅限待审核订单，被合并前的状态固定为 pending
        originalStatus: 'pending',
        productName: row.productName || '',
        optionLabel: row.optionLabel || undefined,
        userName: row.userName || undefined,
        userPhone: row.userPhone || undefined,
        commissionAmount: row.commissionAmount === null || row.commissionAmount === undefined
          ? null
          : Number(row.commissionAmount) || 0,
        mergedAt: row.mergedAt || undefined,
      })),
    ]

    return {
      masterOrderId: masterId,
      mergedCount: rows.length,
      totalCount: rows.length + 1,
      list,
    }
  }

  async createOrder(orderData: OrderCreateData) {
    const idempotencyKey = this.buildIdempotencyKey(orderData)
    if (!idempotencyKey) {
      return this.performCreateOrder(orderData)
    }

    const cache = getGlobalCacheService()
    const resultKey = `order:idem:result:${idempotencyKey}`
    const lockKey = `order:idem:lock:${idempotencyKey}`

    // 锁内先查结果再创建：并发同键请求串行，后到者直接拿到相同订单
    return withRedisLock(
      lockKey,
      async () => {
        const cached = await cache.get<unknown>(resultKey)
        if (cached !== null) {
          const valid = toCachedOrderCreateResult(cached)
          if (valid) return valid
          // 坏缓存不能当未命中：原订单可能已创建，继续写库会造成真实重复订单
          throw new AppError(
            '下单结果暂时无法确认，请稍后使用相同幂等键重试',
            ErrorCode.INTERNAL_SERVER_ERROR,
            HttpStatus.INTERNAL_SERVER_ERROR,
            { reason: 'ORDER_IDEMPOTENCY_CACHE_INVALID', retryable: true }
          )
        }

        const result = await this.performCreateOrder(orderData)
        // 成功才缓存；失败不写，允许调用方用同一个键重试
        await cache.set(resultKey, result, ORDER_IDEMPOTENCY_TTL_SECONDS)
        return result
      },
      { ttlSeconds: ORDER_IDEMPOTENCY_TTL_SECONDS }
    )
  }

  /** 幂等键按用户隔离，避免不同用户偶然撞键互相影响；缺键时返回 null 走原路径 */
  private buildIdempotencyKey(orderData: OrderCreateData): string | null {
    const key = (orderData.idempotencyKey || '').trim()
    const userId = (orderData.userId || '').trim()
    if (!key || !userId) return null
    return `${userId}::${key}`
  }

  private async performCreateOrder(orderData: OrderCreateData) {
    const { productId, userId, optionLabel, redirectUrl, userName, userPhone, sharerId } = orderData

    // B6：定点读取单条商品，避免每次下单拉取全量商品（含长文本与图片 JSON）
    const product = await readProduct(productId)
    if (!product) {
      throwNotFound('产品不存在', ErrorCode.PRODUCT_NOT_FOUND)
    }

    if (product.status !== 'published') {
      throwBadRequest('该产品已下架')
    }

    // 服务端标价是唯一计价依据；前端价格只做一致性比对，不一致时拒绝，
    // 既不按旧价成交也不静默按新价成交。金额保留两位小数比较，规避浮点误差。
    if (orderData.expectedPrice !== undefined) {
      const currentPrice = Number(product.price) || 0
      const cents = (value: number): number => Math.round(value * 100)
      if (cents(currentPrice) !== cents(orderData.expectedPrice)) {
        throw new AppError(
          '价格已变动，请刷新后重试',
          ErrorCode.PRICE_CHANGED,
          HttpStatus.CONFLICT,
          {
            reason: 'PRICE_CHANGED',
            productId: product.id,
            productName: product.title,
            currentPrice,
            submittedPrice: orderData.expectedPrice,
          }
        )
      }
    }

    // 业务规则：做单必须填写客户姓名和手机号（做单记录仅收录完整提交的订单）。
    // 在库存扣减之前校验，校验失败不消耗库存；接口直调/旧缓存客户端也无法绕过
    const cleanName = (userName || '').trim()
    if (!cleanName) {
      throwBadRequest('请填写姓名')
    }
    const cleanPhone = (userPhone || '').trim()
    if (!/^1[3-9]\d{9}$/.test(cleanPhone)) {
      throwBadRequest('请填写正确的手机号')
    }

    // Q8 已决策：禁止团队放单用本人手机号做单自己发布的产品（自审自单闭环的第一道口）
    if (product.ownerType === 'publisher') {
      const owner = await readManager(product.managerId as string)
      if (owner?.phone && owner.phone === cleanPhone) {
        throwForbidden('不能使用团队放单本人手机号做单自己发布的产品')
      }
    }

    // P0-2: 强制使用服务端传入的 userId（来自 req.user.id 或分享归因）
    // 忽略客户端传入的 userId，防止业绩污染
    // 防御兜底：controller 已 401 拦截无归属请求，此处二次防线，严禁生成无归属订单
    if (!userId) {
      throwForbidden('订单缺少归属人，禁止创建')
    }
    const finalUserId = userId

    const user = await readUser(finalUserId)
    const teamName = user?.teamName || ''

    // 订单资源分配：产品未对下单人所属团队开放时禁止做单。
    // 列表/详情已过滤，这里兜底拦截直接调接口（含分享链接直达）的越权做单。
    if (!(await productTeamScopeService.isVisibleToTeam(product.id, teamName))) {
      throwForbidden('该产品暂未对您的团队开放')
    }

    const cleanRedirectUrl = (redirectUrl || '').replace(/`/g, '')
    const cleanOptionLabel = (optionLabel || '').trim()

    // 有选项的产品必须提交真实选项，避免空选项/伪造选项绕过按选项限量
    assertOptionLabelValid(product.options, cleanOptionLabel)

    // 复合码选项（如中行三方一拖三）：一次点击可完成多个任务，不做四要素合并
    const optionConfig = (product.options || []).find(
      (opt) => (opt.label || '').trim() === cleanOptionLabel
    )
    const isCompoundCode = optionConfig?.compoundCode === true
    // 落库前拦截：所选选项没有「提交后跳转」时不算有效做单（不扣库存、不建单、无佣金/交单记录）
    assertOptionRedirectConfigured(product.options, optionConfig, cleanOptionLabel)
    // 只有存在有限量选项时才需要在事务内锁产品行，避免不限量产品被无谓串行
    const hasFiniteOptionLimit = (product.options || []).some(
      (opt) => parseOptionLimit(opt.limit) !== undefined
    )

    // 待审核重复单自动合并键：产品标题 + 产品选项 + 用户姓名 + 用户手机号
    // 复合码订单恒为 NULL：四要素键没有时间维度，若写入会让同客户超过 180 秒的
    // 真实下一单撞唯一索引被误合并；复合码的重复判定改由 180 秒同客户窗口完成
    const normalDedupeKey = buildOrderDedupeKey({
      productName: product.title,
      optionLabel: cleanOptionLabel,
      userName: cleanName,
      userPhone: cleanPhone,
    })
    const dedupeKey = isCompoundCode ? null : normalDedupeKey

    // 双价口径：放单价是产品价（用户展示 + 佣金基数），渠道价是经理→平台结算基数。
    // 历史产品没有渠道价（NULL）时按放单价兜底，差价 0，不做回溯补价。
    const priceCents = Math.round((Number(product.price) || 0) * 100)
    const channelPriceCents = resolveChannelPriceCents(
      product.channelPrice === null || product.channelPrice === undefined
        ? null
        : Math.round(Number(product.channelPrice) * 100),
      priceCents
    )

    const buildOrderBase = (): Omit<OrderRow, 'status'> => ({
      // O13：随机段改用 crypto.randomUUID，保留时间前缀便于人工识别
      id: `o_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      productId,
      userId: finalUserId,
      managerId: product.managerId as string,
      employeeId: '',
      productName: product.title,
      productPrice: product.price,
      // 订单固化渠道价：结算不再回查产品，避免产品改价影响历史订单
      channelPrice: channelPriceCents / 100,
      optionLabel: cleanOptionLabel,
      redirectUrl: cleanRedirectUrl,
      userName: cleanName,
      userPhone: cleanPhone,
      teamName,
      sharerId: sharerId || '',
      isCompoundCode,
      createdAt: new Date().toISOString(),
    })

    // 命中同四要素待审核主记录：本次提交并入该主记录，不扣库存、不生成第二条待审核单
    const mergeInto = async (master: OrderRow) => {
      const mergedOrder: OrderRow = {
        ...buildOrderBase(),
        status: 'merged',
        // 合并单不扣减库存，驳回也不会经过审核
        stockDeducted: 0,
        dedupeKey: null,
        mergedIntoId: master.id,
        // MySQL DATETIME 不接受 ISO 8601（带 T/Z），按北京时间格式化为 YYYY-MM-DD HH:mm:ss
        mergedAt: formatMySQLDateTime(new Date()) ?? undefined,
      }
      await withTransaction(async (conn) => {
        await insertOrder(mergedOrder, conn)
        await incrementOrderMergedCount(master.id, conn)
      })
      return {
        order: { ...master, mergedCount: (master.mergedCount || 0) + 1 },
        remainingStock: isUnlimitedStock(product.stock) ? UNLIMITED_STOCK : Number(product.stock),
      }
    }

    // 正常新建独立订单：库存扣减 + 订单 + 佣金快照同事务提交
    const createStandaloneOrder = async () => {
      // P1-1：库存语义：-1/NULL = 不限量；0 = 售罄；>0 = 剩余数量。
      // B6：扣减移入订单事务，进程异常退出时由事务回滚自动补偿；WHERE stock > 0 仍做乐观锁。
      let remainingStock: number
      const unlimited = isUnlimitedStock(product.stock)
      const currentStock = unlimited ? UNLIMITED_STOCK : Number(product.stock)
      if (currentStock === 0) {
        throwBadRequest('商品已售罄', ErrorCode.INSUFFICIENT_STOCK)
      }
      if (!unlimited) {
        remainingStock = currentStock - 1
      } else {
        // 不限量商品不扣减、不因并发被拦截
        remainingStock = UNLIMITED_STOCK
      }

      // stockDeducted 决定驳回时是否回补，不能再靠「当前库存 > 0」推断
      const order: OrderRow = { ...buildOrderBase(), status: 'pending', dedupeKey, stockDeducted: unlimited ? 0 : 1 }
      try {
        // 订单与佣金快照同事务：快照是后续预付/尾款结算的唯一依据，不能出现无快照订单
        const snapshot = buildCommissionSnapshot({
          orderId: order.id,
          productId: product.id,
          productName: product.title,
          priceCents: Math.round((Number(product.price) || 0) * 100),
          channelPriceCents,
          // 预付强制点 4（下单快照）：团队放单产品无论产品行被谁改成什么值，快照一律 0 预付
          prepayRatio: product.ownerType === 'publisher' ? 0 : (product.prepayRatio ?? null),
        })
        await withTransaction(async (conn) => {
          // 选项额度与库存扣减、订单落库必须同一事务：额度校验失败时不会扣库存也不会建单
          if (hasFiniteOptionLimit) {
            await assertOptionQuotaTx(conn, product.id, cleanOptionLabel)
          }
          if (!unlimited) {
            const [updateResult] = await conn.query<ResultSetHeader>(
              'UPDATE products SET stock = stock - 1, updatedAt = NOW() WHERE id = ? AND stock > 0',
              [product.id]
            )
            if (!updateResult || updateResult.affectedRows === 0) {
              // 库存已被其他请求抢光，抛错使整个事务回滚
              throwBadRequest('库存不足，商品已被抢光', ErrorCode.INSUFFICIENT_STOCK)
            }
          }
          await insertOrder(order, conn)
          await insertCommissionSnapshotTx(conn, snapshot)
        })
      } catch (error) {
        if (isDuplicateOrderKeyError(error)) {
          // 普通订单并发撞 dedupeKey 唯一索引：事务已回滚库存，并入已产生的主记录
          if (dedupeKey) {
            const racedMaster = await findPendingOrderByDedupeKey(dedupeKey)
            if (racedMaster) {
              return mergeInto(racedMaster)
            }
          }
        }
        throw error
      }

      // O11：下单会改变库存、销量与选项额度，立即失效产品详情/列表缓存，避免 5 分钟内数据不一致
      await invalidateProductQuotaCache(productId)

      return { order, remainingStock }
    }

    // 复合码：同账号 + 同产品 + 同选项 + 同客户（姓名 + 手机号）在 180 秒内
    // 视为重复提交，合并到已有订单（不扣库存、不生成快照）；
    // 姓名或手机号不同即视为不同客户，正常独立成单
    if (isCompoundCode) {
      return withOrderDedupeLock(
        `compound:${finalUserId}:${productId}:${cleanOptionLabel}`,
        async () => {
          const recent = await findRecentOrderForCompoundWindow({
            userId: finalUserId,
            productId,
            optionLabel: cleanOptionLabel,
            userName: cleanName,
            userPhone: cleanPhone,
            withinSeconds: COMPOUND_CODE_WINDOW_SECONDS,
          })
          if (recent) {
            const merged = await mergeInto(recent)
            logger.info('[订单] 复合码命中 180 秒同客户窗口，已合并到已有订单', {
              masterOrderId: recent.id,
              userId: finalUserId,
              productId,
              optionLabel: cleanOptionLabel,
              userPhone: maskPhone(cleanPhone),
            })
            return { ...merged, mergedByWindow: true }
          }
          return createStandaloneOrder()
        },
        // 复合码没有 dedupeKey 唯一索引兜底，超时绝不能无锁放行。
        { failOnTimeout: true }
      )
    }

    // 同一去重键串行处理：内存模式下避免并发请求都读不到主记录而各写一条；
    // 数据库模式另有 dedupeKey 唯一索引兜底（createStandaloneOrder 内的唯一键冲突分支）
    return withOrderDedupeLock(normalDedupeKey, async () => {
      const existingMaster = await findPendingOrderByDedupeKey(normalDedupeKey)
      if (existingMaster) {
        return mergeInto(existingMaster)
      }
      return createStandaloneOrder()
    })
  }

  async adminDeleteOrder(orderId: string) {
    const order = await readOrder(orderId)
    if (!order) {
      throwNotFound('订单不存在')
    }

    // R1：审核过、收过单或已产生结算/佣金引用的订单禁止管理员删除，避免对账断链
    const blockers = await findOrderDeletionBlockers(order)
    if (blockers.length > 0) {
      throwBadRequest(`该订单不可删除（${formatDeletionBlockers(blockers)}）`)
    }

    await deleteOrder(orderId)
    await invalidateProductQuotaCache(order.productId)
    // 返回被删除订单，供调用方写入可定位的审计日志
    return order
  }

  async deleteUserOrder(orderId: string, userId: string) {
    const order = await readOrder(orderId)
    if (!order) {
      throwNotFound('订单不存在')
    }

    if (order.userId !== userId) {
      throwForbidden('无权操作此订单')
    }

    // H6：与永久删除同一口径，避免订单能进回收站却永远清不掉
    const blockers = await findOrderDeletionBlockers(order)
    if (blockers.length > 0) {
      throwBadRequest(`该订单不可删除（${formatDeletionBlockers(blockers)}），请联系管理员`)
    }

    await deleteOrder(orderId)
    await invalidateProductQuotaCache(order.productId)
  }

  /**
   * 交单保质期惰性清理：超期未交单的待审核订单软删进回收站。
   * 触发点：用户端拉订单列表/交单/汇总（按本人）、管理端每日收单页（全量）。
   * 清理失败不抛出——读路径可用性优先，残留由下次触发兜底。
   */
  async cleanupStaleUnsubmittedOrders(userId?: string): Promise<number> {
    const staleBefore = formatMySQLDateTime(new Date(Date.now() - SUBMISSION_STALE_DAYS * 24 * 60 * 60 * 1000))
    if (!staleBefore) return 0
    const count = await softDeleteStaleUnsubmittedOrders(staleBefore, userId)
    if (count > 0) {
      logger.info('[交单保质期] 超期未交单自动废弃进回收站', { userId: userId || 'all', count, staleBefore })
    }
    return count
  }

  /**
   * 用户交单：指定式（orderIds）或排除式（excludeIds）。
   * 服务端以当前待交单集合为准，事务内锁定后批量标记，幂等防竞态。
   */
  async submitOrders(
    userId: string,
    input: { orderIds?: string[]; excludeIds?: string[]; remarks?: Record<string, string> }
  ): Promise<OrderSubmissionResult> {
    const hasInclude = Array.isArray(input.orderIds) && input.orderIds.length > 0
    const hasExclude = Array.isArray(input.excludeIds)
    if (!hasInclude && !hasExclude) {
      throwBadRequest('请选择要交单的订单')
    }

    const rows = await markOrdersSubmitted({
      userId,
      orderIds: hasInclude ? input.orderIds : undefined,
      excludeIds: hasInclude ? undefined : input.excludeIds,
      ...(input.remarks ? { remarks: input.remarks } : {}),
    })

    // 按产品分组计数：前端直接展示，供与微信群报数对账
    const groupMap = new Map<string, OrderSubmissionGroup>()
    for (const row of rows) {
      const productName = row.productName || ''
      const optionLabel = row.optionLabel || ''
      const key = `${productName}${optionLabel}`
      const existing = groupMap.get(key)
      if (existing) {
        existing.count += 1
      } else {
        groupMap.set(key, { productName, optionLabel, count: 1 })
      }
    }
    return { submittedCount: rows.length, groups: [...groupMap.values()] }
  }

  /** 用户保存订单备注（交单中心复合码逐单备注）：交单前先落库，交单时再随单校验 */
  async updateUserOrderRemark(userId: string, orderId: string, remark: string): Promise<boolean> {
    return saveUserOrderRemark(userId, orderId, remark)
  }

  /**
   * 撤回交单（单条/批量）：直接复用一键撤销的判定与落库，
   * 两条通道的守卫不允许分叉（收单记录 / 审核痕迹 / 佣金结算资金流程）。
   */
  async unsubmitOrders(
    userId: string,
    orderIds: string[]
  ): Promise<UnsubmitResult> {
    if (orderIds.length === 0) {
      throwBadRequest('请选择要撤回的订单')
    }
    const result = await this.revokeAllSubmittedOrders(userId, orderIds)
    const receivedReason = FLOW_SKIP_REASON['收单记录']
    const skippedReceived = result.skippedReasons
      .filter((item) => item.reason === receivedReason)
      .reduce((sum, item) => sum + item.count, 0)
    return {
      updated: result.revoked,
      skippedReceived,
      skipped: result.skipped,
      skippedReasons: result.skippedReasons,
    }
  }

  /**
   * 一键撤销（待收单整页回退待交单）：整批一次事务落库，逐单归类跳过原因。
   *
   * 只撤销「本人 + 已交单 + 未收单 + 未进入佣金/结算/审核流程」的订单；
   * 命中收单记录或资金流程的订单只拦截不撤销，涉及资金的数据一律不动。
   * 幂等：重复点击时订单已是未交单，全部按「未交单」跳过，成功数为 0。
   */
  async revokeAllSubmittedOrders(
    userId: string,
    orderIds: string[]
  ): Promise<RevokeSubmissionResult> {
    const ids = [...new Set(orderIds)]
    if (ids.length === 0) {
      throwBadRequest('请选择要撤销的订单')
    }

    const skippedMap = new Map<string, string[]>()
    const skip = (reason: string, id: string): void => {
      const list = skippedMap.get(reason) || []
      list.push(id)
      skippedMap.set(reason, list)
    }

    const candidates = await readOrdersForRevoke(userId, ids)
    const candidateMap = new Map(candidates.map(order => [order.id, order]))

    const submittedIds: string[] = []
    for (const id of ids) {
      const order = candidateMap.get(id)
      if (!order) {
        skip('订单不存在或已删除', id)
        continue
      }
      if (!order.submitted) {
        skip('未交单', id)
        continue
      }
      submittedIds.push(id)
    }

    // 已收单：平台已确认并联动预付流水，撤销会造成账实不符，单独跳过
    const receipts = await readOrderReceiptsByOrderIds(submittedIds)
    const openIds = submittedIds.filter((id) => {
      if (!receipts.has(id)) return true
      skip(FLOW_SKIP_REASON['收单记录'], id)
      return false
    })

    // 已进入佣金/结算/审核流程：复用删单守卫同一口径，逐单拦截并说明原因
    const openRows = openIds
      .map(id => candidateMap.get(id))
      .filter((row): row is RevokeCandidateRow => Boolean(row))
    const blockers = await getOrderDeletionBlockers(openRows)
    const revocableIds: string[] = []
    for (const id of openIds) {
      const hits = blockers.get(id) ?? []
      if (hits.length === 0) {
        revocableIds.push(id)
        continue
      }
      skip(describeFlowBlockers(hits), id)
    }

    const revoked = await revokeSubmittedOrdersTx(userId, revocableIds)

    // 事务内复核落选的单（判定后被收单/审核/结算/删除）：如实归入「状态已变化」，不虚构成功数
    if (revoked < revocableIds.length) {
      const residual = new Map(
        (await readOrdersForRevoke(userId, revocableIds)).map(order => [order.id, order])
      )
      for (const id of revocableIds) {
        const order = residual.get(id)
        if (!order || order.submitted) skip('状态已变化，未撤销', id)
      }
    }

    const skippedReasons: RevokeSkippedReason[] = [...skippedMap.entries()].map(
      ([reason, reasonIds]) => ({ reason, count: reasonIds.length, orderIds: reasonIds })
    )
    return {
      revoked,
      skipped: skippedReasons.reduce((sum, item) => sum + item.count, 0),
      skippedReasons,
    }
  }

  /** 交单中心汇总计数（底部菜单角标 / 页签计数） */
  async getSubmissionSummary(
    userId: string
  ): Promise<{ unsubmitted: number; pendingReceipt: number; received: number }> {
    return readSubmissionSummary(userId)
  }

  /** 交单中心日历按天单量：本人范围 + 页签口径 + 自然日闭区间，只返回有单的日期 */
  async getSubmissionCalendarCounts(params: {
    userId: string
    tab: 'pendingReceipt' | 'received'
    start: string
    end: string
  }): Promise<Array<{ date: string; count: number }>> {
    return readSubmissionCalendarCounts(params)
  }

  /** 回收站列表：逐行下发能否永久删除与阻断清单，文案由客户端组装 */
  async getDeletedOrders(userId: string) {
    const orders = await readDeletedOrders(userId)
    const blockers = await getOrderDeletionBlockers(orders)
    return orders.map((order) => {
      const hits = blockers.get(order.id) ?? []
      return { ...order, canPurge: hits.length === 0, purgeBlockers: hits }
    })
  }

  async restoreOrder(orderId: string, userId: string) {
    const orders = await readDeletedOrders(userId)
    const order = orders.find((o) => o.id === orderId)

    if (!order) {
      throwNotFound('订单不存在或不在回收站')
    }

    if (order.userId !== userId) {
      throwForbidden('无权操作此订单')
    }

    // 待审核订单恢复时重新占用去重键；若同四要素已有待审核主记录，则恢复为被合并记录。
    // 复合码订单不参与四要素合并，恢复时保持 dedupeKey 为 NULL
    const dedupeKey = order.status === 'pending' && !order.isCompoundCode
      ? buildOrderDedupeKey({
        productName: order.productName,
        optionLabel: order.optionLabel,
        userName: order.userName,
        userPhone: order.userPhone,
      })
      : null

    if (dedupeKey) {
      // 2.8：恢复 → 标记合并 → 主单计数 → 归还原单占用库存，四步必须同一事务，
      // 否则中途失败会留下「已恢复但仍占库存」或「计数漂移」的半完成态。
      const mergeRestoredInto = async (masterId: string) => {
        await withTransaction(async (conn) => {
          await restoreOrder(order.id, null, conn)
          await applyOrderMerge(order.id, masterId, conn)
          await incrementOrderMergedCount(masterId, conn)
          // 软删不归还库存；并入主单后原单不再单独占用量，归还它在创建时扣掉的那一件
          const product = await readProduct(order.productId)
          const restoreProductId = resolveStockRestoreProductId(order, product)
          if (restoreProductId) {
            await restoreOrderStockTx(conn, restoreProductId)
          }
        })
      }

      const existingMaster = await findPendingOrderByDedupeKey(dedupeKey)
      if (existingMaster && existingMaster.id !== orderId) {
        await mergeRestoredInto(existingMaster.id)
        await invalidateProductQuotaCache(order.productId)
        return
      }
      try {
        await restoreOrder(orderId, dedupeKey)
        await invalidateProductQuotaCache(order.productId)
        return
      } catch (error) {
        if (!isDuplicateOrderKeyError(error)) {
          throw error
        }
        // 并发恢复撞唯一索引：回退后并入已产生的主记录
        const racedMaster = await findPendingOrderByDedupeKey(dedupeKey)
        if (racedMaster && racedMaster.id !== orderId) {
          await mergeRestoredInto(racedMaster.id)
        } else {
          await restoreOrder(orderId, null)
        }
        await invalidateProductQuotaCache(order.productId)
        return
      }
    }

    await restoreOrder(orderId)
    await invalidateProductQuotaCache(order.productId)
  }

  /** 永久删除订单（物理删除，仅限本人回收站中的订单，不可恢复） */
  async purgeOrder(orderId: string, userId: string) {
    const orders = await readDeletedOrders(userId)
    const order = orders.find((o) => o.id === orderId)

    if (!order) {
      throwNotFound('订单不存在或不在回收站')
    }

    if (order.userId !== userId) {
      throwForbidden('无权操作此订单')
    }

    // 与软删除同一口径：审核过/收过单/有结算佣金引用均不可物理删除
    const blockers = await findOrderDeletionBlockers(order)
    if (blockers.length > 0) {
      throwBadRequest(`该订单不可永久删除（${formatDeletionBlockers(blockers)}）`)
    }

    // 订单一旦消失就没人再回补这件库存，删除成功后需与驳回同源地归还占用
    const product = order.productId ? await readProduct(order.productId) : null
    const stockRestoreProductId = resolveStockRestoreProductId(order, product)

    // 判定与删除之间的并发写入（收单标记、结算建单）不会触发外键，必须在同一事务内复检并回滚
    await withTransaction(async (conn) => {
      const result = await purgeOrderTx(conn, {
        orderId,
        referenceTables: ORDER_FINANCIAL_REFERENCES.map((ref) => ref.table),
        stockRestoreProductId,
      })
      if (!result.ok) {
        throwBadRequest('该订单状态已变化，请刷新后重试')
      }
    })

    // 物理删除后订单行不复存在，返回给调用方写入可定位的审计日志
    return order
  }

  async submitFundAccount(orderId: string, userId: string, fundAccount: string) {
    const order = await readOrder(orderId)
    if (!order) {
      throwNotFound('订单不存在')
    }

    if (order.userId !== userId) {
      throwForbidden('无权操作此订单')
    }

    // M7：资金账号仅在做单待审核阶段允许修改，进入审核/发放流程后一律拒绝
    if (order.status !== 'pending') {
      throwBadRequest('该订单已进入结算流程，不可修改资金账号')
    }

    const invalid = validatePlainText(fundAccount, { label: '资金账号', maxLength: FUND_ACCOUNT_MAX_LENGTH })
    if (invalid) {
      throwBadRequest(invalid)
    }

    await updateOrder(orderId, { fundAccount: fundAccount.trim() })
  }

  async reviewOrder(orderId: string, params: OrderReviewParams): Promise<OrderRow> {
    const { action, reason, operator } = params
    const order = await readOrder(orderId)
    if (!order) {
      throwNotFound('订单不存在')
    }

    assertOperatorCanHandle(order, operator)

    const transition = assertTransitionAllowed(action, order.status, '无效的审核操作')

    const nowMySQL = formatMySQLDateTime(new Date())!

    // M1：同客户同产品若已有进入资金流程的订单，默认返回 409 交人工判断；
    // 同客户同产品多单属正常业务，不做唯一约束、不禁止重复做单。
    // 同产品不同选项（如不同券商）是不同任务；复合码订单再按「券商备注」
    // (orders.remark) 区分，只有产品、选项、备注都相同才算重复。
    if (action === 'approve' && !params.force && order.userPhone && order.productId) {
      const conflict = await findDuplicateOrder(order.userPhone, order.productId, order.id, {
        optionLabel: order.optionLabel ?? '',
        ...(order.isCompoundCode ? { remark: order.remark ?? '' } : {}),
      })
      if (conflict) {
        const error = new Error(
          order.isCompoundCode
            ? '该客户已有同产品、同券商备注的订单在流程中，请确认是否重复'
            : '该客户已有同产品在流程中的订单，请确认是否重复'
        ) as Error & {
          code?: number
          data?: unknown
        }
        error.code = 409
        error.data = {
          conflict: {
            id: conflict.id,
            userName: conflict.userName,
            productName: conflict.productName,
            optionLabel: conflict.optionLabel ?? '',
            productPrice: conflict.productPrice,
            status: conflict.status,
            createdAt: conflict.createdAt,
            remark: conflict.remark ?? '',
          },
        }
        throw error
      }
    }

    let updated = false
    const settlementOperator = {
      adminId: operator?.id || 'system',
      adminName: operator?.name || '',
      operatorRole: operator?.role || 'system',
      ip: operator?.ip || '',
      userAgent: operator?.userAgent || '',
    }
    if (action === 'approve') {
      // 历史后台代下单可能归属 admin_1 等非推广账号，这类订单没有佣金收款人；
      // commissions.userId 外键指向 users，必须在写入前确认归属账号真实存在。
      const commissionOwner = order.userId ? await readUser(order.userId) : null
      // 事务：更新订单 + 创建待发放佣金记录 + 生成尾款（缺预付时自动补建），原子提交
      updated = await applyOrderReview(
        orderId,
        { reviewedAt: nowMySQL },
        transition.from,
        transition.to,
        commissionOwner
          ? {
              id: `c_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
              orderId: order.id,
              userId: order.userId,
              managerId: order.managerId,
              productName: order.productName,
              amount: order.productPrice,
              status: CommissionStatus.PENDING,
            }
          : undefined,
        undefined,
        async (conn) => {
          const result = await completeOrderTx(conn, { orderId, ...settlementOperator })
          if (result.ok) {
            // 首次审核通过的事实写入发件箱（同事务），供 AI 获客系统衡量渠道质量。
            // 幂等由 event_outbox 的 UNIQUE(eventType, aggregateId) 保证：重复审核不会重复发事件。
            // payload 严禁金额字段（金额属结算域，不进增长域）。
            await writeEventTx(conn, {
              eventType: 'order.first_approved',
              aggregateId: orderId,
              // userId 供 growth 按线索回填"首单通过"；金额属结算域，永不进增长域
            payload: buildFirstApprovedPayload({
              orderId,
              userId: order.userId ?? '',
              approvedAt: nowMySQL,
              productId: order.productId ?? '',
            }),
            })
            return
          }
          const error = new Error(
            result.reason === 'ORDER_ALREADY_SETTLED'
              ? '订单已结算，无法重复生成尾款'
              : result.reason === 'PREPAY_NOT_GENERATED'
                ? '预付款流水生成失败，审核未生效，请稍后重试'
                : '订单状态已变化，审核未生效，请刷新后重试'
          ) as Error & { code?: number }
          error.code = 409
          throw error
        }
      )
    } else if (action === 'reject') {
      // P1-1：按「下单时是否真实扣减过库存」回补，不再用当前库存推断。
      // 历史订单没有 stockDeducted（NULL），按产品是否限量兼容判定；
      // 不限量商品（-1/NULL）从未扣减，不回补，避免 -1 → 0 漂移。
      const product = order.productId ? await readProduct(order.productId) : null
      const stockRestoreProductId = resolveStockRestoreProductId(order, product)
      // 事务：更新订单 + 库存回补 + 驳回结算处理（作废尾款/生成预付款应退款），原子提交
      updated = await applyOrderReview(
        orderId,
        { reviewedAt: nowMySQL, rejectReason: reason || '推广无效' },
        transition.from,
        transition.to,
        undefined,
        stockRestoreProductId,
        async (conn) => {
          await rejectOrderSettlementTx(conn, {
            orderId,
            reason: reason || '推广无效',
            ...settlementOperator,
          })
        }
      )
    } else {
      throwBadRequest('无效的审核操作')
    }

    if (!updated) {
      // 并发下订单已被审核
      throwBadRequest('该订单已审核')
    }

    // 驳回会释放该选项额度，失效产品详情缓存，避免用户端继续显示 0 剩余
    if (action === 'reject') {
      await invalidateProductQuotaCache(order.productId)
    }

    return {
      ...order,
      status: action === 'approve' ? 'approved' : 'rejected',
      reviewedAt: nowMySQL,
      ...(action === 'reject' ? { rejectReason: reason || '推广无效' } : {}),
    }
  }

  async updateOrderTeamName(orderId: string, teamName: string): Promise<OrderRow> {
    const order = await readOrder(orderId)
    if (!order) {
      throwNotFound('订单不存在')
    }
    // 团队名称允许清空（订单沿用用户当前团队归属），但拒绝超长与控制字符
    const invalid = validatePlainText(teamName, {
      label: '团队名称',
      maxLength: ORDER_TEAM_NAME_MAX_LENGTH,
      allowEmpty: true,
    })
    if (invalid) {
      throwBadRequest(invalid)
    }
    await updateOrder(orderId, { teamName: teamName.trim() })
    // 返回更新前的订单快照，供调用方记录「旧值 → 新值」
    return order
  }
}

export const orderService: OrderService = new OrderServiceImpl()