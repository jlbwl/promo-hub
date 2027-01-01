
import logger from '../utils/logger.js'
import { formatDate, getErrorMessage, throwBadRequest } from '@promo/shared'
import type { OrderStats } from '@promo/shared'
import { query, queryOne, withTransaction } from '../db.js'
import { escapeLikePattern, likeContains } from '../utils/like.js'
import {
  buildNameLookupPattern,
  buildNumberLookupPattern,
  buildPhoneLookupPattern,
  type LookupPattern,
} from '../utils/commissionAudit/mask.js'
import { readYuan, toCents, toYuan } from '../utils/moneyDualWrite.js'
import type { OrderRow } from '../data-memory.js'

type TxConn = Parameters<Parameters<typeof withTransaction>[0]>[0]

/** 数据库原始行：额外携带分镜像列 */
type OrderDbRow = OrderRow & {
  productPriceCents?: number | string | null
}

// 显式列名：避免 SELECT * 随迁移新增列被动改变返回结构；
// productPrice 为 DECIMAL，mysql2 默认返回字符串，读取时统一归一为 number。
const ORDER_COLUMNS =
  'id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, optionLabel, remark, redirectUrl, ' +
  'userName, userPhone, teamName, fundAccount, status, reviewedAt, rejectReason, addedToPaymentAt, ' +
  'settledAt, transferredFromManager, transferredAt, managedBy, createdAt, updatedAt, deleted, ' +
  'deletedAt, dedupeKey, compoundDedupeKey, mergedIntoId, mergedAt, mergedCount, payoutBatchId, stockDeducted, completedAt, isCompoundCode, ' +
  'submitted, submittedAt'
const ORDER_SELECT = `SELECT ${ORDER_COLUMNS} FROM orders`

function normalizeOrderRow(row: OrderDbRow): OrderRow {
  const { productPriceCents, ...rest } = row
  const rawCompound = (row as { isCompoundCode?: unknown }).isCompoundCode
  const rawSubmitted = (row as { submitted?: unknown }).submitted
  return {
    ...rest,
    productPrice: readYuan(productPriceCents, row.productPrice),
    isCompoundCode: rawCompound === 1 || rawCompound === true,
    submitted: rawSubmitted === 1 || rawSubmitted === true,
  }
}

/** 动态 SET 时同步维护分镜像列 */
function pushMoneyMirror(key: string, val: unknown, sets: string[], values: unknown[]): void {
  if (key === 'productPrice') {
    sets.push('productPriceCents = ?')
    values.push(toCents(val))
    return
  }
  if (key === 'channelPrice') {
    sets.push('channelPriceCents = ?')
    values.push(toCents(val))
  }
}

/**
 * 渠道价（元）：分优先、回退元；两者都缺失返回 null。
 * null = 迁移前的历史订单，结算按 productPrice 兜底（差价 0）。
 */
function readChannelPriceYuan(cents: unknown, yuan: unknown): number | null {
  if (cents !== null && cents !== undefined && cents !== '') {
    const value = Number(cents)
    if (Number.isFinite(value)) return value / 100
  }
  if (yuan === null || yuan === undefined || yuan === '') return null
  const value = Number(yuan)
  return Number.isFinite(value) ? value : null
}

export async function readOrders(): Promise<OrderRow[]> {
  // 被合并去重的重复单不参与列表/统计/销量等任何读取路径
  const rows = (await query(
    `${ORDER_SELECT} WHERE deleted = 0 AND status <> 'merged' ORDER BY createdAt DESC`
  )) as OrderRow[]
  return rows.map(normalizeOrderRow)
}

/**
 * 佣金数据导出筛选：与列表（GET /orders）使用同一套参数口径，
 * 导出范围只受筛选条件约束，不受列表分页影响。
 */
export interface OrderExportFilters {
  managerId?: string
  teamName?: string
  /** 逗号分隔的多状态，调用方已按白名单收敛 */
  status?: string
  keyword?: string
  reviewedStartDate?: string
  reviewedEndDate?: string
}

/**
 * 佣金数据备份导出：keyset（createdAt + id 游标）倒序分页读取符合条件的有效订单。
 * 不做 OFFSET、不重复统计总数，避免深分页与全表载入内存；
 * 筛选条件与列表一致（管理员按经理/团队/状态/关键词/审核日期），
 * teamName 缺失的历史订单用 users.teamName 兜底，与列表口径保持一致。
 */
export async function readOrdersForExport(
  cursor?: { createdAt: string | Date; id: string },
  limit = 200,
  filters: OrderExportFilters = {}
): Promise<Array<OrderRow & { userTeamName?: string | null }>> {
  const conditions = ['o.deleted = 0', "o.status <> 'merged'"]
  const values: unknown[] = []
  if (filters.managerId) {
    conditions.push('o.managerId = ?')
    values.push(filters.managerId)
  }
  if (filters.teamName) {
    // 与列表同口径：按订单上的团队名称精确匹配
    conditions.push('o.teamName = ?')
    values.push(filters.teamName)
  }
  if (filters.status) {
    const statuses = filters.status.split(',').map((item) => item.trim()).filter(Boolean)
    if (statuses.length === 1) {
      conditions.push('o.status = ?')
      values.push(statuses[0])
    } else if (statuses.length > 1) {
      conditions.push(`o.status IN (${statuses.map(() => '?').join(', ')})`)
      values.push(...statuses)
    }
  }
  if (filters.keyword) {
    conditions.push(
      "(o.productName LIKE ? ESCAPE '!' OR o.optionLabel LIKE ? ESCAPE '!' OR o.userName LIKE ? ESCAPE '!' OR o.userPhone LIKE ? ESCAPE '!' OR o.id LIKE ? ESCAPE '!')"
    )
    const like = likeContains(filters.keyword)
    values.push(like, like, like, like, like)
  }
  if (filters.reviewedStartDate) {
    conditions.push('o.reviewedAt >= ?')
    values.push(`${filters.reviewedStartDate} 00:00:00`)
  }
  if (filters.reviewedEndDate) {
    // 与列表一致：结束日次日 00:00:00 为开区间边界
    conditions.push('o.reviewedAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${filters.reviewedEndDate} 00:00:00`)
  }
  if (cursor) {
    conditions.push('(o.createdAt < ? OR (o.createdAt = ? AND o.id < ?))')
    values.push(cursor.createdAt, cursor.createdAt, cursor.id)
  }

  const rows = (await query(
    `SELECT o.*, u.teamName AS userTeamName
     FROM orders o
     LEFT JOIN users u ON u.id = o.userId
     WHERE ${conditions.join(' AND ')}
     ORDER BY o.createdAt DESC, o.id DESC
     LIMIT ?`,
    [...values, limit]
  )) as Array<OrderDbRow & { userTeamName?: string | null }>

  return rows.map((row) => {
    // 渠道价只给导出用（o.* 会带回来），普通订单读取的列清单不含它，避免透给推广者端
    const { channelPriceCents, channelPrice, ...rest } = row as OrderDbRow & {
      channelPrice?: unknown
      channelPriceCents?: unknown
    }
    return {
      ...normalizeOrderRow(rest as OrderDbRow),
      channelPrice: readChannelPriceYuan(channelPriceCents, channelPrice),
      userTeamName: row.userTeamName,
    }
  })
}

// 订单中"用户+团队名称"去重组合（用于后台筛选用户下拉选项）
export interface OrderUserOption {
  userId: string
  userName?: string | null
  userPhone?: string | null
  teamName?: string | null
  orderCount: number
}

// M26：订单筛选下拉是聚合查询，前端高频打开筛选时用 60 秒缓存兜住
let orderUserOptionsCache: { data: OrderUserOption[]; at: number } | null = null
const ORDER_USER_OPTIONS_TTL_MS = 60 * 1000

export async function readOrderUserOptions(): Promise<OrderUserOption[]> {
  if (orderUserOptionsCache && Date.now() - orderUserOptionsCache.at < ORDER_USER_OPTIONS_TTL_MS) {
    return orderUserOptionsCache.data
  }
  const data = (await query(
    `SELECT userId, userName, userPhone, teamName, COUNT(*) as orderCount
     FROM orders WHERE deleted = 0 AND status <> 'merged'
     GROUP BY userId, userName, userPhone, teamName
     ORDER BY MAX(createdAt) DESC`
  )) as OrderUserOption[]
  orderUserOptionsCache = { data, at: Date.now() }
  return data
}

export async function readOrder(id: string): Promise<OrderRow | null> {
  const row = (await queryOne(`${ORDER_SELECT} WHERE id = ? AND deleted = 0`, [id])) as OrderRow | null
  return row ? normalizeOrderRow(row) : null
}

/** 佣金 AI 审单的匹配池行：只读匹配需要的列，避免把整行敏感字段带进内存 */
export interface CommissionAuditOrderRow {
  id: string
  productName: string
  optionLabel: string
  userName: string
  /** 客户手机号（明文）：渠道清单只给手机号可见段时作为匹配键 */
  userPhone: string
  /** 订单备注：常带券商与卡号（`中泰[卡277576]`），库内选项只有产品名时靠它区分券商 */
  remark: string
  fundAccount: string
  productPrice: number
  status: string
  createdAt: string
  /** 是否已删除：不参与命中，仅用于把「未命中」解释成「记录已被删除」 */
  deleted: boolean
}

/**
 * 读取某渠道经理名下参与审单匹配的订单。
 *
 * 权限边界：只按 managerId 精确过滤，绝不做跨渠道读取。
 * 已审核/已发放/已驳回的订单也要读出来：截图重复上传时用于给出「已审核」而不是「未命中」。
 * 已删除订单也读出来（只用于解释原因，永远不会被审核）：截图里出现被删除的记录时，
 * 操作者需要看到「记录已被删除」而不是含糊的「未命中」。
 */
export async function readOrdersForCommissionAudit(
  managerId: string,
  limit = 2000
): Promise<CommissionAuditOrderRow[]> {
  const rows = (await query(
    `SELECT id, productName, optionLabel, userName, userPhone, remark, fundAccount, productPrice, productPriceCents, status, createdAt, deleted
     FROM orders
     WHERE managerId = ? AND status <> 'merged'
     ORDER BY createdAt DESC
     LIMIT ?`,
    [managerId, limit]
  )) as Array<{
    id: string
    productName?: string | null
    optionLabel?: string | null
    userName?: string | null
    userPhone?: string | null
    remark?: string | null
    fundAccount?: string | null
    productPrice?: number | string | null
    productPriceCents?: number | string | null
    status?: string | null
    createdAt?: string | Date | null
    deleted?: number | string | boolean | null
  }>

  return rows.map((row) => ({
    id: row.id,
    productName: row.productName || '',
    optionLabel: row.optionLabel || '',
    userName: row.userName || '',
    userPhone: row.userPhone || '',
    remark: row.remark || '',
    fundAccount: row.fundAccount || '',
    productPrice: readYuan(row.productPriceCents, row.productPrice),
    status: row.status || '',
    createdAt: formatDate(row.createdAt ?? null),
    deleted: Number(row.deleted ?? 0) === 1,
  }))
}

/** 佣金 AI 审单匹配池上限：只取本渠道最近 N 单（保留上限，避免历史订单全量进内存） */
export const COMMISSION_AUDIT_POOL_LIMIT = 2000
/** 池外精确补查单次最多补回的行数（补查本身同样有界，防止异常宽条件把整库拉进内存） */
export const COMMISSION_AUDIT_SUPPLEMENT_LIMIT = 500

export interface CommissionAuditOrderPool {
  rows: CommissionAuditOrderRow[]
  /** 该经理名下参与匹配的订单总数（不受上限影响，用于判断是否截断） */
  total: number
  limit: number
  /** 是否因上限被截断：true 表示还有更早的订单没有进入匹配池 */
  truncated: boolean
}

/**
 * 读取佣金审单匹配池，并显式返回是否被上限截断。
 *
 * 原实现只返回行数组，调用方拿不到「还有更早订单没参与匹配」这一事实，
 * 历史订单会被静默报成「未命中」。这里把总数与上限一起返回，由调用方
 * 在结果里给出 poolTruncated 警告，并按截图关键字段做池外精确补查。
 */
export async function readCommissionAuditOrderPool(
  managerId: string,
  limit = COMMISSION_AUDIT_POOL_LIMIT
): Promise<CommissionAuditOrderPool> {
  const rows = await readOrdersForCommissionAudit(managerId, limit)
  const countRow = (await queryOne(
    `SELECT COUNT(*) AS total FROM orders WHERE managerId = ? AND status <> 'merged'`,
    [managerId]
  )) as { total?: number | string } | null
  const total = Number(countRow?.total) || 0
  return { rows, total, limit, truncated: total > rows.length }
}

/** 池外补查用的关键字段（均来自截图原文，可能带脱敏） */
export interface CommissionAuditPoolLookupKeys {
  /** 客户姓名：明文等值，脱敏按可见字收窄 */
  names?: string[]
  /** 手机号：明文等值，可见段按前后缀收窄 */
  phones?: string[]
  /** 保证金账号 / 银行卡号 / 营业部代码：按可见数字在 fundAccount 与备注里查 */
  numbers?: string[]
  /** 截图券商（如「中泰」）：只用于收窄可见字过短的脱敏姓名，不单独作为查询条件 */
  brokers?: string[]
}

/** `prefix%` / `%suffix` / `prefix%suffix`（已转义，配合 SQL 的 ESCAPE '!'） */
function likePatternOf(pattern: LookupPattern): string {
  const prefix = pattern.prefix ? escapeLikePattern(pattern.prefix) : ''
  const suffix = pattern.suffix ? escapeLikePattern(pattern.suffix) : ''
  return `${prefix}%${suffix}`
}

/** 可见数字在「资金账号」或「订单备注」中的包含匹配（备注常写 `中泰[卡277576]`） */
function numberClause(pattern: LookupPattern): { sql: string; params: string[] } | null {
  if (pattern.exact) {
    const value = likeContains(pattern.exact)
    return { sql: `(fundAccount LIKE ? ESCAPE '!' OR remark LIKE ? ESCAPE '!')`, params: [value, value] }
  }
  const clauses: string[] = []
  const params: string[] = []
  if (pattern.prefix) {
    const value = `${escapeLikePattern(pattern.prefix)}%`
    clauses.push(`(fundAccount LIKE ? ESCAPE '!' OR remark LIKE ? ESCAPE '!')`)
    params.push(value, value)
  }
  if (pattern.suffix) {
    const value = `%${escapeLikePattern(pattern.suffix)}`
    clauses.push(`(fundAccount LIKE ? ESCAPE '!' OR remark LIKE ? ESCAPE '!')`)
    params.push(value, value)
  }
  if (clauses.length === 0) return null
  return { sql: clauses.join(' AND '), params }
}

/**
 * 池外精确补查：按截图关键字段（姓名/手机号/备注券商/卡号可见段）定向查本人名下
 * 未进入匹配池的订单，补到的订单仍走原有匹配规则参与判定。
 *
 * 边界：
 * - 仍然只按 managerId 过滤，绝不跨渠道；
 * - 只查池外（excludeIds 在内存里排除，避免 2000 个 id 拼进 SQL）；
 * - 券商只用于收窄「可见字过短的脱敏姓名（如 `陈*`）」，不单独作为条件，
 *   否则会把该券商全部订单拉进池子，反而让别的行匹配变模糊。
 */
export async function readCommissionAuditOrdersOutsidePool(
  managerId: string,
  keys: CommissionAuditPoolLookupKeys,
  excludeIds: string[],
  limit = COMMISSION_AUDIT_SUPPLEMENT_LIMIT
): Promise<{ rows: CommissionAuditOrderRow[]; truncated: boolean }> {
  const clauses: string[] = []
  const params: unknown[] = []

  const push = (sql: string, values: unknown[]): void => {
    clauses.push(sql)
    params.push(...values)
  }

  const brokers = (keys.brokers ?? []).map((item) => String(item ?? '').trim()).filter(Boolean)

  for (const name of new Set((keys.names ?? []).map((item) => String(item ?? '').trim()).filter(Boolean))) {
    const pattern = buildNameLookupPattern(name)
    if (!pattern) continue
    if (pattern.exact) {
      push('userName = ?', [pattern.exact])
      continue
    }
    const visible = (pattern.prefix?.length ?? 0) + (pattern.suffix?.length ?? 0)
    // 可见字过短的脱敏姓名（`陈*`、`鲁*锋`）单独 LIKE 太宽，用截图券商收窄
    if (visible <= 2 && brokers.length > 0) {
      const brokerPattern = likeContains(brokers[0])
      push(
        `(userName LIKE ? ESCAPE '!' AND (optionLabel LIKE ? ESCAPE '!' OR remark LIKE ? ESCAPE '!'))`,
        [likePatternOf(pattern), brokerPattern, brokerPattern]
      )
      continue
    }
    push('userName LIKE ? ESCAPE \'!\'', [likePatternOf(pattern)])
  }

  for (const phone of new Set((keys.phones ?? []).map((item) => String(item ?? '').trim()).filter(Boolean))) {
    const pattern = buildPhoneLookupPattern(phone)
    if (!pattern) continue
    if (pattern.exact) push('userPhone = ?', [pattern.exact])
    else push('userPhone LIKE ? ESCAPE \'!\'', [likePatternOf(pattern)])
  }

  for (const number of new Set((keys.numbers ?? []).map((item) => String(item ?? '').trim()).filter(Boolean))) {
    const pattern = buildNumberLookupPattern(number)
    if (!pattern) continue
    const clause = numberClause(pattern)
    if (clause) push(clause.sql, clause.params)
  }

  if (clauses.length === 0) return { rows: [], truncated: false }

  const excluded = new Set(excludeIds)
  const sql = `SELECT id, productName, optionLabel, userName, userPhone, remark, fundAccount, productPrice, productPriceCents, status, createdAt, deleted
     FROM orders
     WHERE managerId = ? AND status <> 'merged' AND (${clauses.join(' OR ')})
     ORDER BY createdAt DESC
     LIMIT ?`
  const raw = (await query(sql, [managerId, ...params, limit])) as Array<{
    id: string
    productName?: string | null
    optionLabel?: string | null
    userName?: string | null
    userPhone?: string | null
    remark?: string | null
    fundAccount?: string | null
    productPrice?: number | string | null
    productPriceCents?: number | string | null
    status?: string | null
    createdAt?: string | Date | null
    deleted?: number | string | boolean | null
  }>

  const rows = raw
    .filter((row) => !excluded.has(row.id))
    .map((row) => ({
      id: row.id,
      productName: row.productName || '',
      optionLabel: row.optionLabel || '',
      userName: row.userName || '',
      userPhone: row.userPhone || '',
      remark: row.remark || '',
      fundAccount: row.fundAccount || '',
      productPrice: readYuan(row.productPriceCents, row.productPrice),
      status: row.status || '',
      createdAt: formatDate(row.createdAt ?? null),
      deleted: Number(row.deleted ?? 0) === 1,
    }))

  // LIMIT 命中说明条件仍然过宽，补查结果被截断——调用方需要显式提示，不能假装补全了
  return { rows, truncated: raw.length >= limit }
}

export async function getOrderStats(managerId?: string): Promise<OrderStats> {
  // 被合并去重的重复单不计入任何统计口径
  let whereClause = "deleted = 0 AND status <> 'merged'"
  const params: string[] = []
  if (managerId) {
    whereClause += ' AND managerId = ?'
    params.push(managerId)
  }

  const sql = `SELECT
    COUNT(*) as total,
    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
    SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved,
    SUM(CASE WHEN status = 'pending_payment' THEN 1 ELSE 0 END) as pendingPayment,
    SUM(CASE WHEN status = 'settled' THEN 1 ELSE 0 END) as settled,
    SUM(CASE WHEN status = 'settled' THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END) / 100 as settledAmount,
    SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected
  FROM orders WHERE ${whereClause}`

  const result = (await queryOne(sql, params)) as {
    total?: number | string
    pending?: number | string
    approved?: number | string
    pendingPayment?: number | string
    settled?: number | string
    settledAmount?: number | string
    rejected?: number | string
  } | null

  return {
    total: Number(result?.total) || 0,
    pending: Number(result?.pending) || 0,
    approved: Number(result?.approved) || 0,
    pendingPayment: Number(result?.pendingPayment) || 0,
    settled: Number(result?.settled) || 0,
    settledAmount: Number(result?.settledAmount) || 0,
    rejected: Number(result?.rejected) || 0,
  }
}

/**
 * M1：查询同客户同产品已进入资金流程的订单（排除当前订单）
 *
 * 同产品不同选项（如不同券商）属不同任务，不互相判重；
 * 复合码订单再叠加券商备注（orders.remark）：只有备注相同才算重复，
 * 避免同产品下的第 2 个子任务审核时被误判为重单。
 */
export interface DuplicateOrderOptions {
  /** 产品选项；传 undefined 表示不看选项 */
  optionLabel?: string | null
  /** 复合码券商备注；传 undefined 表示不看备注（非复合码订单） */
  remark?: string | null
}

export async function findDuplicateOrder(
  userPhone: string,
  productId: string,
  excludeOrderId: string,
  options: DuplicateOrderOptions = {}
): Promise<OrderRow | null> {
  const values: unknown[] = [excludeOrderId, userPhone, productId]
  const conditions: string[] = []
  if (options.optionLabel !== undefined) {
    conditions.push("TRIM(COALESCE(optionLabel, '')) = ?")
    values.push((options.optionLabel ?? '').trim())
  }
  if (options.remark !== undefined) {
    conditions.push("TRIM(COALESCE(remark, '')) = ?")
    values.push((options.remark ?? '').trim())
  }
  const extraWhere = conditions.length ? ` AND ${conditions.join(' AND ')}` : ''
  const row = await queryOne<OrderDbRow>(
    `SELECT id, userName, productName, optionLabel, productPrice, productPriceCents, status, createdAt, remark
     FROM orders
     WHERE deleted = 0 AND id <> ? AND userPhone = ? AND productId = ?
       AND status IN ('approved','pending_payment','settled')${extraWhere}
     ORDER BY createdAt DESC LIMIT 1`,
    values
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 用户维度的订单统计（M26）：直接聚合 SQL，避免读取全部订单后在内存过滤
 */
export async function getUserOrderStats(userId: string): Promise<OrderStats> {
  const sql = `SELECT
    COUNT(*) as total,
    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
    SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved,
    SUM(CASE WHEN status = 'pending_payment' THEN 1 ELSE 0 END) as pendingPayment,
    SUM(CASE WHEN status = 'settled' THEN 1 ELSE 0 END) as settled,
    SUM(CASE WHEN status = 'settled' THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END) / 100 as settledAmount,
    SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected
  FROM orders WHERE deleted = 0 AND status <> 'merged' AND userId = ?`

  const result = (await queryOne(sql, [userId])) as {
    total?: number | string
    pending?: number | string
    approved?: number | string
    pendingPayment?: number | string
    settled?: number | string
    settledAmount?: number | string
    rejected?: number | string
  } | null

  return {
    total: Number(result?.total) || 0,
    pending: Number(result?.pending) || 0,
    approved: Number(result?.approved) || 0,
    pendingPayment: Number(result?.pendingPayment) || 0,
    settled: Number(result?.settled) || 0,
    settledAmount: Number(result?.settledAmount) || 0,
    rejected: Number(result?.rejected) || 0,
  }
}

/** 内部佣金摘要用：本人最近几单，只暴露安全字段（无手机号/资金号/备注）。 */
export interface UserOrderBrief {
  id: string
  productName: string
  amount: number
  status: string
  createdDate: string
}

export async function readRecentOrdersForUser(
  userId: string,
  limit = 3
): Promise<UserOrderBrief[]> {
  const safeLimit = Math.min(5, Math.max(1, Math.trunc(limit) || 3))
  // 日期在 SQL 里按 +08:00 会话时区格式化，避免 mysql2 转 Date 后跨时区错一天
  const rows = (await query(
    `SELECT id, productName, productPrice, productPriceCents, status,
            DATE_FORMAT(createdAt, '%Y-%m-%d') AS createdDate
     FROM orders
     WHERE deleted = 0 AND status <> 'merged' AND userId = ?
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
    [userId, safeLimit]
  )) as Array<OrderDbRow & { createdDate?: string | null }>

  return rows.map((row) => ({
    id: String(row.id || ''),
    productName: String(row.productName || ''),
    amount: readYuan(row.productPriceCents, row.productPrice),
    status: String(row.status || ''),
    createdDate: String(row.createdDate || ''),
  }))
}

export async function readDeletedOrders(userId?: string): Promise<OrderRow[]> {
  const params: string[] = []
  let sql = `${ORDER_SELECT} WHERE deleted = 1 ORDER BY deletedAt DESC`
  if (userId) {
    sql = `${ORDER_SELECT} WHERE deleted = 1 AND userId = ? ORDER BY deletedAt DESC`
    params.push(userId)
  }
  const rows = (await query(sql, params)) as OrderRow[]
  return rows.map(normalizeOrderRow)
}

export async function writeOrders(orders: OrderRow[]): Promise<void> {
  for (const o of orders) {
    const existing = await queryOne('SELECT id FROM orders WHERE id = ?', [o.id])
    if (existing) {
      await query(
        `UPDATE orders SET productId=?, userId=?, managerId=?, employeeId=?, productName=?, productPrice=?, productPriceCents=?, channelPrice=?, channelPriceCents=?, optionLabel=?, redirectUrl=?, userName=?, userPhone=?, teamName=?, fundAccount=?, status=?, reviewedAt=?, rejectReason=?, addedToPaymentAt=?, settledAt=?, transferredFromManager=?, transferredAt=?, managedBy=?, stockDeducted=?, isCompoundCode=?, compoundDedupeKey=? WHERE id=?`,
        [o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.channelPrice ?? null, toCents(o.channelPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager', o.stockDeducted ?? null, o.isCompoundCode ? 1 : 0, o.compoundDedupeKey || null, o.id]
      )
    } else {
      await query(
        `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, channelPrice, channelPriceCents, optionLabel, redirectUrl, userName, userPhone, teamName, fundAccount, status, reviewedAt, rejectReason, addedToPaymentAt, settledAt, transferredFromManager, transferredAt, managedBy, isCompoundCode, compoundDedupeKey, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.channelPrice ?? null, toCents(o.channelPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager', o.isCompoundCode ? 1 : 0, o.compoundDedupeKey || null]
      )
    }
  }
}

export async function insertOrder(o: OrderRow, conn?: TxConn): Promise<void> {
  const sql = `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, channelPrice, channelPriceCents, optionLabel, redirectUrl, userName, userPhone, teamName, status, dedupeKey, compoundDedupeKey, mergedIntoId, mergedAt, mergedCount, stockDeducted, isCompoundCode, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`
  const params = [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.channelPrice ?? null, toCents(o.channelPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.status || 'pending', o.dedupeKey || null, o.compoundDedupeKey || null, o.mergedIntoId || null, o.mergedAt || null, o.mergedCount || 0, o.stockDeducted ?? 0, o.isCompoundCode ? 1 : 0]
  if (conn) {
    await conn.query(sql, params)
    return
  }
  await query(sql, params)
}

/**
 * 按去重键查询待审核主记录（唯一索引保证同键至多一条）
 */
export async function findPendingOrderByDedupeKey(dedupeKey: string): Promise<OrderRow | null> {
  if (!dedupeKey) return null
  const row = await queryOne<OrderRow>(
    `${ORDER_SELECT} WHERE dedupeKey = ? AND status = 'pending' AND deleted = 0 LIMIT 1`,
    [dedupeKey]
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 复合码 180 秒窗口：同账号 + 同产品 + 同选项 + 同客户（姓名 + 手机号）
 * 在窗口内是否已有待审核订单。用于识别同客户的重复提交；
 * 姓名或手机号不同视为不同客户，不命中。
 */
export async function findRecentOrderForCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  userName: string
  userPhone: string
  withinSeconds: number
}): Promise<OrderRow | null> {
  const row = await queryOne<OrderDbRow>(
    `${ORDER_SELECT}
     WHERE deleted = 0
       AND status = 'pending'
       AND userId = ? AND productId = ? AND optionLabel = ?
       AND userName = ? AND userPhone = ?
       AND createdAt >= DATE_SUB(NOW(), INTERVAL ? SECOND)
     ORDER BY createdAt DESC
     LIMIT 1`,
    [
      params.userId,
      params.productId,
      params.optionLabel,
      params.userName,
      params.userPhone,
      params.withinSeconds,
    ]
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 统计复合码窗口内同客户的其它待审核订单数量（用于结算侧重复单告警）。
 * 不阻断业务，仅作为并发重复点击的事后告警信号。
 */
export async function countOrdersInCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  userName: string
  userPhone: string
  withinSeconds: number
  excludeOrderId: string
}): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM orders
     WHERE deleted = 0 AND status = 'pending'
       AND userId = ? AND productId = ? AND optionLabel = ?
       AND userName = ? AND userPhone = ?
       AND id <> ? AND createdAt >= DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [
      params.userId,
      params.productId,
      params.optionLabel,
      params.userName,
      params.userPhone,
      params.excludeOrderId,
      params.withinSeconds,
    ]
  )
  return Number(row?.count || 0)
}

/**
 * 主记录合并计数 +1（合并了几条重复单）
 */
export async function incrementOrderMergedCount(id: string, conn?: TxConn): Promise<void> {
  const sql = 'UPDATE orders SET mergedCount = COALESCE(mergedCount, 0) + 1 WHERE id = ?'
  if (conn) {
    await conn.query(sql, [id])
    return
  }
  await query(sql, [id])
}

/**
 * 将一条待审核订单标记为已合并，并指向主记录（不物理删除，保留追溯）
 */
export async function applyOrderMerge(orderId: string, masterId: string, conn?: TxConn): Promise<void> {
  const sql =
    "UPDATE orders SET status = 'merged', mergedIntoId = ?, mergedAt = NOW(), dedupeKey = NULL WHERE id = ?"
  if (conn) {
    await conn.query(sql, [masterId, orderId])
    return
  }
  await query(sql, [masterId, orderId])
}

/** 被合并行的只读底账行（用于主记录合并明细接口） */
export interface MergedOrderRow {
  id: string
  productName: string | null
  optionLabel: string | null
  userName: string | null
  userPhone: string | null
  status: string
  employeeId: string | null
  createdAt: string
  mergedAt: string | null
  commissionAmount: number | string | null
}

/**
 * 查询主记录被合并掉的原始订单（只读，不参与列表/统计）
 * 仅返回 status='merged' 且未软删、mergedIntoId 指向该主记录的行
 */
export async function readMergedOrders(masterId: string): Promise<MergedOrderRow[]> {
  return (await query(
    `SELECT o.id, o.productName, o.optionLabel, o.userName, o.userPhone, o.status,
            o.employeeId, o.createdAt, o.mergedAt,
            COALESCE(c.amountCents, ROUND(c.amount * 100)) / 100 AS commissionAmount
     FROM orders o
     LEFT JOIN commissions c ON c.orderId = o.id
     WHERE o.mergedIntoId = ? AND o.status = 'merged' AND o.deleted = 0
     ORDER BY o.createdAt ASC, o.id ASC`,
    [masterId]
  )) as MergedOrderRow[]
}

/**
 * orders 表允许动态 UPDATE 的字段白名单（与 writeOrders 全量更新列保持一致）。
 * 防止调用方意外传入任意 key 拼接进 SQL（mass assignment / SQL 注入纵深防御）。
 */
const ORDER_MUTABLE_FIELDS = new Set([
  'productId', 'userId', 'managerId', 'employeeId', 'productName', 'productPrice',
  'optionLabel', 'redirectUrl', 'userName', 'userPhone', 'teamName', 'fundAccount',
  'status', 'reviewedAt', 'rejectReason', 'addedToPaymentAt', 'settledAt',
  'transferredFromManager', 'transferredAt', 'managedBy', 'isCompoundCode',
])

export async function updateOrder(id: string, fields: object): Promise<void> {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (key === 'id' || !ORDER_MUTABLE_FIELDS.has(key)) continue
    sets.push(`${key} = ?`)
    values.push(val ?? null)
    pushMoneyMirror(key, val, sets, values)
  }
  if (sets.length === 0) return
  values.push(id)
  await query(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`, values)
}

/**
 * 条件更新：仅当订单当前状态为 expectedStatus 时生效（防并发重复审核/结算）
 * @returns 是否命中更新
 */
export async function updateOrderIfStatus(
  id: string,
  fields: object,
  expectedStatus: string
): Promise<boolean> {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (key === 'id' || key === 'status' || !ORDER_MUTABLE_FIELDS.has(key)) continue
    sets.push(`${key} = ?`)
    values.push(val ?? null)
    pushMoneyMirror(key, val, sets, values)
  }
  if (sets.length === 0) return false
  sets.push('status = ?')
  values.push((fields as Record<string, unknown>).status)
  values.push(id, expectedStatus)
  const result = (await query(
    `UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ?`,
    values
  )) as { affectedRows?: number }
  return (result?.affectedRows ?? 0) > 0
}

/**
 * 订单审核（事务）：条件更新订单状态 + 可选创建佣金记录 + 可选库存回补，原子提交
 * 订单状态条件更新未命中（并发下已被审核）时回滚并返回 false
 */
export async function applyOrderReview(
  orderId: string,
  fields: object,
  expectedStatus: string,
  nextStatus: string,
  commissionInsert?: {
    id: string
    orderId: string
    userId?: string
    managerId?: string
    productName?: string
    amount?: number
    status?: string
  },
  stockRestoreProductId?: string,
  settlementEffect?: (conn: TxConn) => Promise<void>
): Promise<boolean> {
  return withTransaction(async (conn) => {
    // 审核/驳回后不再处于待审核，释放去重键，允许后续同四要素的新单重新成为主记录
    const sets: string[] = ['status = ?', 'dedupeKey = NULL']
    const values: unknown[] = [nextStatus]
    for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
      if (key === 'id' || key === 'status' || !ORDER_MUTABLE_FIELDS.has(key)) continue
      sets.push(`${key} = ?`)
      values.push(val ?? null)
      pushMoneyMirror(key, val, sets, values)
    }
    values.push(orderId, expectedStatus)
    const [result] = await conn.query(
      `UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ?`,
      values
    )
    if ((result as { affectedRows?: number }).affectedRows === 0) return false

    if (commissionInsert) {
      await conn.query(
        `INSERT INTO commissions (id, orderId, userId, managerId, productName, amount, amountCents, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          commissionInsert.id,
          commissionInsert.orderId || '',
          commissionInsert.userId || '',
          commissionInsert.managerId || '',
          commissionInsert.productName || '',
          commissionInsert.amount || 0,
          toCents(commissionInsert.amount || 0),
          commissionInsert.status || 'pending',
        ]
      )
    }

    if (stockRestoreProductId) {
      await restoreOrderStockTx(conn, stockRestoreProductId)
    }

    // 审核结果驱动的结算动作与审核本身同事务：失败则审核整体回滚
    if (settlementEffect) {
      await settlementEffect(conn)
    }
    return true
  })
}

export async function deleteOrder(id: string): Promise<void> {
  // 软删时释放去重键，避免已删除订单占用同键待审核主记录的唯一位置
  await query(
    'UPDATE orders SET deleted = 1, deletedAt = NOW(), dedupeKey = NULL, compoundDedupeKey = NULL WHERE id = ?',
    [id]
  )
}

export async function restoreOrder(id: string, dedupeKey: string | null = null, conn?: TxConn): Promise<void> {
  // 同时刷新 updatedAt：交单保质期的惰性清理以 createdAt/updatedAt 双时间判定，
  // 恢复的单从回收站回来视为「重新激活」，保质期从恢复时刻重新计算
  const sql = 'UPDATE orders SET deleted = 0, deletedAt = NULL, dedupeKey = ?, updatedAt = NOW() WHERE id = ?'
  if (conn) {
    await conn.query(sql, [dedupeKey, id])
    return
  }
  await query(sql, [dedupeKey, id])
}

/** purgeOrderTx 的失败原因：订单不满足删除条件，或事务内复查发现新写入的资金引用 */
export type PurgeOrderTxResult =
  | { ok: true }
  | { ok: false; reason: 'ORDER_NOT_PURGEABLE' | 'FINANCIAL_REFERENCE_APPEARED' }

/** 回补下单时占用的一件库存（审核驳回与永久删除共用同一口径） */
export async function restoreOrderStockTx(conn: TxConn, productId: string): Promise<void> {
  await conn.query(
    'UPDATE products SET stock = COALESCE(stock, 0) + 1, updatedAt = NOW() WHERE id = ?',
    [productId]
  )
}

/**
 * 事务内物理删除回收站中的待审核订单：锁行 → 复查资金引用 → 随单销毁佣金快照 → 删订单 → 回补库存。
 *
 * 引用复查必须与删除同事务：daily_order_receipts、order_refunds 等表对 orders 没有外键，
 * 服务层判定与删除之间写入的收单/结算记录不会被数据库拦住，只能在这里复检。
 * referenceTables 只接受调用方模块内常量，不拼接外部输入。
 * 任一步不满足即返回原因，由调用方在同一事务回调里抛错触发回滚，
 * 避免出现「快照已删、订单还在」的半完成态。
 */
export async function purgeOrderTx(
  conn: TxConn,
  input: {
    orderId: string
    referenceTables: readonly string[]
    /** 下单时真实扣减过库存时传入产品 ID，订单删除成功后回补 */
    stockRestoreProductId?: string
  }
): Promise<PurgeOrderTxResult> {
  const [locked] = await conn.query(
    "SELECT 1 AS ok FROM orders WHERE id = ? AND deleted = 1 AND status = 'pending' FOR UPDATE",
    [input.orderId]
  )
  if ((locked as unknown[]).length === 0) return { ok: false, reason: 'ORDER_NOT_PURGEABLE' }

  const referenceSql = input.referenceTables
    .map((table) => `SELECT EXISTS(SELECT 1 FROM ${table} WHERE orderId = ?) AS hit`)
    .join(' UNION ALL ')
  const [refs] = await conn.query(referenceSql, input.referenceTables.map(() => input.orderId))
  if ((refs as Array<{ hit: number | string }>).some((row) => Number(row?.hit) > 0)) {
    return { ok: false, reason: 'FINANCIAL_REFERENCE_APPEARED' }
  }

  await conn.query('DELETE FROM commission_snapshots WHERE orderId = ?', [input.orderId])
  const [deleted] = await conn.query('DELETE FROM orders WHERE id = ?', [input.orderId])
  if (Number((deleted as { affectedRows?: number }).affectedRows ?? 0) !== 1) {
    return { ok: false, reason: 'ORDER_NOT_PURGEABLE' }
  }
  // 订单已不存在却仍占着一件库存会让限量商品越卖越少，回补与删除必须同事务
  if (input.stockRestoreProductId) {
    await restoreOrderStockTx(conn, input.stockRestoreProductId)
  }
  return { ok: true }
}

/**
 * 每日收单：按做单时间（createdAt）自然日读取当日全部有效订单。
 *
 * 口径与订单列表一致：排除已删除（deleted=1）与已合并去重（status='merged'）记录；
 * teamName 为空的历史订单回填用户当前团队名，避免按团队分组时出现空归属。
 * 只读查询，不修改任何订单数据。
 */
export async function readOrdersByCreatedDate(date: string): Promise<OrderRow[]> {
  // 「已收单」标记随订单一次 JOIN 取回，避免按订单逐条查询（N+1）
  const rows = (await query(
    `SELECT o.*, u.teamName AS userTeamName,
            r.markedAt AS receivedMarkedAt, r.markedByName AS receivedMarkedByName
     FROM orders o
     LEFT JOIN users u ON u.id = o.userId
     LEFT JOIN daily_order_receipts r ON r.orderId = o.id
     WHERE o.deleted = 0
       AND o.status <> 'merged'
       AND o.createdAt >= ?
       AND o.createdAt < DATE_ADD(?, INTERVAL 1 DAY)
     ORDER BY o.createdAt ASC`,
    [`${date} 00:00:00`, `${date} 00:00:00`]
  )) as (OrderRow & {
    userTeamName?: string | null
    receivedMarkedAt?: string | null
    receivedMarkedByName?: string | null
  })[]

  return rows.map((order) => {
    const { userTeamName, receivedMarkedAt, receivedMarkedByName, ...rest } = order
    return {
      ...rest,
      productPrice: readYuan((order as OrderDbRow).productPriceCents, order.productPrice),
      submitted: (order as { submitted?: unknown }).submitted === 1 || (order as { submitted?: unknown }).submitted === true,
      teamName: order.teamName || userTeamName || '',
      received: !!receivedMarkedAt,
      receivedAt: receivedMarkedAt || undefined,
      receivedByName: receivedMarkedByName || '',
    }
  })
}

/**
 * 更新订单备注（管理端收单备注）。
 * 备注悬挂在订单本身，只改这一列，不影响状态、金额与收单标记。
 */
export async function updateOrderRemark(orderId: string, remark: string): Promise<boolean> {
  const result = (await query(
    'UPDATE orders SET remark = ? WHERE id = ? AND deleted = 0',
    [remark, orderId]
  )) as { affectedRows?: number }
  return (Number(result?.affectedRows) || 0) > 0
}

/**
 * 更新用户自己的订单备注（用户端交单中心左滑「券商备注」）。
 * 只放开本人、未删除、待审核且未收单的订单：已收单的数据不允许被回溯改写；
 * 已交单但未收单仍可修改，便于交单后更正子任务名/券商信息。
 * 该列与管理端每日收单「填写备注」共用，允许两端互相覆盖和清空。
 */
export async function saveUserOrderRemark(
  userId: string,
  orderId: string,
  remark: string
): Promise<boolean> {
  const existing = await query(
    `SELECT o.id FROM orders o
     WHERE o.id = ? AND o.userId = ? AND o.deleted = 0 AND o.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)
     LIMIT 1`,
    [orderId, userId]
  )
  if (!Array.isArray(existing) || existing.length === 0) return false

  await query(
    `UPDATE orders o SET o.remark = ?
     WHERE o.id = ? AND o.userId = ? AND o.deleted = 0 AND o.status = 'pending'
       AND NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)`,
    [remark, orderId, userId]
  )
  return true
}

/** 已收单按天折叠：单日明细返回上限；超出时由 hasMore 提示改用收单日期查看当天全部 */
const RECEIVED_DAY_ORDER_LIMIT = 200

/** 已收单按自然日折叠的分组（收单时间口径，与交单中心日历角标同源） */
export interface OrderDayGroup {
  /** 收单自然日 YYYY-MM-DD（daily_order_receipts.markedAt 的北京墙钟日期） */
  date: string
  /** 当天单量（服务端全量统计，可能大于 orders.length） */
  count: number
  /** 当天金额合计（元，两位小数） */
  amount: number
  orders: OrderRow[]
  /** 当天单量超过单日上限时 true，orders 只含该日最近 RECEIVED_DAY_ORDER_LIMIT 条 */
  hasMore: boolean
}

export interface OrderPageResult {
  list: OrderRow[]
  total: number
  /** 仅 groupBy=receivedDay 时返回：按收单日倒序的天分组 */
  days?: OrderDayGroup[]
  /** 仅 groupBy=receivedDay 时返回：命中的自然日总数（此时 page/pageSize 以「天」为单位） */
  totalDays?: number
}

/** 批量补 teamName 并归一金额/布尔列：普通分页与按天分组共用同一口径 */
async function normalizeOrderRows(orders: OrderRow[]): Promise<OrderRow[]> {
  const userIds = Array.from(new Set(orders.map(o => o.userId).filter(Boolean)))
  const usersMap = new Map<string, string | null | undefined>()
  if (userIds.length > 0) {
    try {
      const users = (await query(
        `SELECT id, teamName FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`,
        userIds
      )) as { id: string; teamName?: string | null }[]
      users.forEach(user => {
        usersMap.set(user.id, user.teamName)
      })
    } catch (e) {
      logger.warn('[订单查询] 获取用户信息失败', { error: e instanceof Error ? e.message : String(e) })
    }
  }

  return orders.map(order => ({
    ...order,
    productPrice: readYuan((order as OrderDbRow).productPriceCents, order.productPrice),
    submitted: (order as { submitted?: unknown }).submitted === 1 || (order as { submitted?: unknown }).submitted === true,
    // MySQL 返回 1/0，统一收敛为布尔，前端按 isCompoundCode === true 判定复合码单
    isCompoundCode: (order as { isCompoundCode?: unknown }).isCompoundCode === 1 || (order as { isCompoundCode?: unknown }).isCompoundCode === true,
    teamName: order.teamName || usersMap.get(order.userId) || '',
  }))
}

/**
 * 已收单按天分组分页（交单中心「已收单」折叠）：
 * - 分页单位是「自然日」而不是订单条数，同一天的订单天然落在同一页，不会被页边界切开；
 * - 天摘要（单量 + 金额合计）由服务端聚合，前端组头数字是全天真实值；
 * - 天内明细按收单时间倒序，超过单日上限时截断并置 hasMore。
 */
async function readReceivedDayPage(params: {
  whereClause: string
  values: unknown[]
  total: number
  page: number
  pageSize: number
  offset: number
}): Promise<OrderPageResult> {
  const daysCountResult = (await queryOne(
    `SELECT COUNT(DISTINCT DATE(rc.markedAt)) AS totalDays
     FROM orders
     JOIN daily_order_receipts rc ON rc.orderId = orders.id
     WHERE ${params.whereClause}`,
    params.values
  )) as { totalDays?: number | string } | null
  const totalDays = Number(daysCountResult?.totalDays) || 0
  if (totalDays === 0) return { list: [], total: params.total, days: [], totalDays: 0 }

  const summaryRows = (await query(
    `SELECT DATE_FORMAT(rc.markedAt, '%Y-%m-%d') AS date,
            COUNT(1) AS count,
            SUM(COALESCE(orders.productPriceCents, ROUND(orders.productPrice * 100))) AS amountCents
     FROM orders
     JOIN daily_order_receipts rc ON rc.orderId = orders.id
     WHERE ${params.whereClause}
     GROUP BY date
     ORDER BY date DESC
     LIMIT ? OFFSET ?`,
    [...params.values, params.pageSize, params.offset]
  )) as Array<{ date?: string | null; count?: number | string | null; amountCents?: number | string | null }>

  // 本页天按 date DESC 分页，落在同一段连续自然日里：一次取回整段区间的明细，避免逐日查询
  // （单页最多 30 天 → 最多 30 次额外查询）。单日上限交给窗口函数按天分区截断，
  // 取回行数上限仍是 RECEIVED_DAY_ORDER_LIMIT × 本页天数，不会因为天数变多而放大。
  const daySummaries = summaryRows
    .map((row) => ({
      date: String(row.date || ''),
      count: Number(row.count) || 0,
      amount: toYuan(row.amountCents) ?? 0,
    }))
    .filter((day) => !!day.date)
  if (daySummaries.length === 0) return { list: [], total: params.total, days: [], totalDays }

  const rangeStart = `${daySummaries[daySummaries.length - 1].date} 00:00:00`
  const rangeEnd = `${daySummaries[0].date} 00:00:00`
  const detailRows = (await query(
    `SELECT * FROM (
       SELECT ${ORDER_COLUMNS},
              DATE_FORMAT(rc.markedAt, '%Y-%m-%d') AS receivedDay,
              ROW_NUMBER() OVER (
                PARTITION BY DATE(rc.markedAt)
                ORDER BY rc.markedAt DESC, id DESC
              ) AS dayRank
       FROM orders
       JOIN daily_order_receipts rc ON rc.orderId = orders.id
       WHERE ${params.whereClause}
         AND rc.markedAt >= ? AND rc.markedAt < DATE_ADD(?, INTERVAL 1 DAY)
     ) day_slice
     WHERE dayRank <= ?
     ORDER BY receivedDay DESC, dayRank ASC`,
    [...params.values, rangeStart, rangeEnd, RECEIVED_DAY_ORDER_LIMIT]
  )) as Array<OrderRow & { receivedDay?: string | null; dayRank?: number | string }>

  // 内存按天归并，天顺序沿用天摘要（date DESC），天内顺序沿用窗口排序（收单时间倒序、id 兜底）
  const ordersByDay = new Map<string, OrderRow[]>()
  for (const row of detailRows) {
    const date = String(row.receivedDay || '')
    if (!date) continue
    const order = { ...row }
    delete order.receivedDay
    delete order.dayRank
    const bucket = ordersByDay.get(date)
    if (bucket) bucket.push(order)
    else ordersByDay.set(date, [order])
  }

  const dayRows: Array<Omit<OrderDayGroup, 'orders'> & { orders: OrderRow[] }> = daySummaries.map((day) => {
    const rows = ordersByDay.get(day.date) || []
    return {
      date: day.date,
      count: day.count,
      amount: day.amount,
      orders: rows,
      hasMore: day.count > rows.length,
    }
  })

  const normalized = await normalizeOrderRows(dayRows.flatMap((day) => day.orders))
  const byId = new Map(normalized.map((order) => [order.id, order]))
  return {
    list: normalized,
    total: params.total,
    days: dayRows.map((day) => ({
      date: day.date,
      count: day.count,
      amount: day.amount,
      hasMore: day.hasMore,
      orders: day.orders
        .map((order) => byId.get(order.id))
        .filter((order): order is OrderRow => !!order),
    })),
    totalDays,
  }
}

export async function getOrdersPaginated(params: {
  userId?: string
  managerId?: string
  employeeId?: string
  status?: string
  managedBy?: string
  userPhone?: string
  teamName?: string
  keyword?: string
  onlyDuplicate?: boolean
  /** 交单标记筛选（用户端交单中心）：true=仅已交单，false=仅未交单 */
  submitted?: boolean
  /** 收单标记筛选（交单中心待收单/已收单页签）：true=仅已收单，false=仅未收单 */
  received?: boolean
  /** 审核日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  reviewedStartDate?: string
  reviewedEndDate?: string
  /** 做单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  createdStartDate?: string
  createdEndDate?: string
  /** 交单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai）；无交单时间的历史单不会被日期条件命中 */
  submittedStartDate?: string
  submittedEndDate?: string
  /** 收单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai）：按 daily_order_receipts.markedAt 归日 */
  receivedStartDate?: string
  receivedEndDate?: string
  /**
   * 列表排序字段（白名单）：createdAt=做单时间倒序（默认），submittedAt=交单时间倒序，
   * receivedAt=收单时间倒序（已收单页签/导出），
   * userName=按客户姓名排序（姓名 + 脱敏前手机号 + id 组合，保证同客户行聚在一起且翻页稳定）
   */
  orderBy?: 'createdAt' | 'submittedAt' | 'receivedAt' | 'userName'
  /** 仅 orderBy=userName 时生效：升序（默认）/降序 */
  sortOrder?: 'asc' | 'desc'
  /**
   * 分组维度：receivedDay=按收单自然日折叠（仅 received=true 生效）。
   * 该模式下 page/pageSize 以「天」为单位，响应追加 days/totalDays
   */
  groupBy?: 'receivedDay'
  page?: number
  pageSize?: number
}): Promise<OrderPageResult> {
  const whereConditions: string[] = ['deleted = 0', "status <> 'merged'"]
  const values: unknown[] = []

  if (params.userId) {
    whereConditions.push('userId = ?')
    values.push(params.userId)
  }
  if (params.userPhone) {
    whereConditions.push('userPhone = ?')
    values.push(params.userPhone)
  }
  if (params.teamName) {
    whereConditions.push('teamName = ?')
    values.push(params.teamName)
  }
  if (params.managerId) {
    whereConditions.push('managerId = ?')
    values.push(params.managerId)
  }
  if (params.employeeId) {
    whereConditions.push('employeeId = ?')
    values.push(params.employeeId)
  }
  if (params.status) {
    // 支持逗号分隔的多状态（如 approved,pending_payment），单状态保持原查询
    const statuses = params.status.split(',').map((item) => item.trim()).filter(Boolean)
    if (statuses.length === 1) {
      whereConditions.push('status = ?')
      values.push(statuses[0])
    } else if (statuses.length > 1) {
      whereConditions.push(`status IN (${statuses.map(() => '?').join(', ')})`)
      values.push(...statuses)
    }
  }
  if (params.managedBy) {
    whereConditions.push('managedBy = ?')
    values.push(params.managedBy)
  }
  if (params.keyword) {
    // 产品名称列同时展示通用名称（productName）与具体产品名（optionLabel）；
    // 关键词同时覆盖客户姓名、手机号与订单编号，已收单搜索可直接按单号定位
    whereConditions.push(
      "(productName LIKE ? ESCAPE '!' OR optionLabel LIKE ? ESCAPE '!' OR userName LIKE ? ESCAPE '!' OR userPhone LIKE ? ESCAPE '!' OR id LIKE ? ESCAPE '!')"
    )
    const like = likeContains(params.keyword)
    values.push(like, like, like, like, like)
  }
  if (params.reviewedStartDate) {
    whereConditions.push('reviewedAt >= ?')
    values.push(`${params.reviewedStartDate} 00:00:00`)
  }
  if (params.reviewedEndDate) {
    // 与操作日志一致：结束日次日 00:00:00 为开区间边界
    // reviewedAt 为 NULL 的历史订单不参与比较，不会被任何审核日期条件命中
    whereConditions.push('reviewedAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.reviewedEndDate} 00:00:00`)
  }
  if (params.createdStartDate) {
    whereConditions.push('createdAt >= ?')
    values.push(`${params.createdStartDate} 00:00:00`)
  }
  if (params.createdEndDate) {
    // 做单时间：结束日次日 00:00:00 为开区间边界，起止自然日都整天覆盖
    whereConditions.push('createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.createdEndDate} 00:00:00`)
  }
  if (params.submittedStartDate) {
    // 交单日期：DATETIME 存北京时间墙钟，直接按自然日边界比较；
    // submittedAt 为 NULL 的历史单不参与比较，自然被排除
    whereConditions.push('submittedAt >= ?')
    values.push(`${params.submittedStartDate} 00:00:00`)
  }
  if (params.submittedEndDate) {
    whereConditions.push('submittedAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.submittedEndDate} 00:00:00`)
  }
  if (params.receivedStartDate || params.receivedEndDate) {
    // 收单日期：已完成收单的订单才有时收单时间，条件合并进同一个 EXISTS，
    // 保证起止边界作用于同一条收单记录（收单标记为订单粒度，一行一单）
    const receiptConditions = ['r.orderId = orders.id']
    if (params.receivedStartDate) {
      receiptConditions.push('r.markedAt >= ?')
      values.push(`${params.receivedStartDate} 00:00:00`)
    }
    if (params.receivedEndDate) {
      receiptConditions.push('r.markedAt < DATE_ADD(?, INTERVAL 1 DAY)')
      values.push(`${params.receivedEndDate} 00:00:00`)
    }
    whereConditions.push(
      `EXISTS (SELECT 1 FROM daily_order_receipts r WHERE ${receiptConditions.join(' AND ')})`
    )
  }
  if (params.onlyDuplicate) {
    // 只看重单：筛选被自动合并过的待审核主记录（mergedCount > 0），
    // 与状态、关键词、做单/审核日期、经理归属等条件 AND 叠加；分页与 COUNT 共用同一条件
    whereConditions.push('mergedCount > 0')
  }
  if (params.submitted !== undefined) {
    whereConditions.push('submitted = ?')
    values.push(params.submitted ? 1 : 0)
  }
  if (params.received !== undefined) {
    // 收单标记在 daily_order_receipts 独立表，用 EXISTS 子查询避免给 COUNT/分页查询引入 JOIN
    whereConditions.push(
      params.received
        ? 'EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = orders.id)'
        : 'NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = orders.id)'
    )
    if (!params.received) {
      // 待收单 = 已交单待平台收单：已驳回的单审核已结束，不再「等收单」，
      // 与撤回守卫（只有未审核的待收单可撤回）同一口径，避免出现折不掉的待收单
      whereConditions.push("status <> 'rejected'")
    }
  }

  const whereClause = whereConditions.join(' AND ')

  const page = Math.max(1, parseInt(String(params.page || 1), 10))
  // groupBy=receivedDay 时 pageSize 语义为「每页天数」，其余场景仍是每页条数
  const pageSize = Math.min(100, Math.max(1, parseInt(String(params.pageSize || 20), 10)))
  const offset = (page - 1) * pageSize

  try {
    const countResult = (await queryOne(
      `SELECT COUNT(1) as total FROM orders WHERE ${whereClause}`,
      values
    )) as { total?: number | string } | null
    const total = Number(countResult?.total) || 0

    // 已收单按天折叠：分页单位改为自然日，响应追加 days/totalDays（list/total 保持兼容）
    if (params.groupBy === 'receivedDay' && params.received === true) {
      return await readReceivedDayPage({ whereClause, values, total, page, pageSize, offset })
    }

    let orders: OrderRow[] = []
    if (total > 0) {
      // 排序字段白名单：只允许按做单时间（默认）、交单时间、收单时间或客户姓名排序，禁止外部拼接。
      // 姓名排序用「姓名 + 手机号（库中原值）+ id」组合键：同姓名同手机号的行聚在一起，
      // 末位唯一键保证 OFFSET 翻页时不会重复或漏行。
      const nameDirection = params.sortOrder === 'desc' ? 'DESC' : 'ASC'
      const orderByClause =
        params.orderBy === 'userName'
          ? `userName ${nameDirection}, userPhone ${nameDirection}, id ${nameDirection}`
          : params.orderBy === 'receivedAt'
            // 收单时间在 daily_order_receipts：按单取值排序，与已收单页签的归日口径一致
            ? '(SELECT r.markedAt FROM daily_order_receipts r WHERE r.orderId = orders.id) DESC, id DESC'
            : params.orderBy === 'submittedAt'
              ? 'submittedAt DESC, id DESC'
              : 'createdAt DESC'
      orders = (await query(
        `${ORDER_SELECT} WHERE ${whereClause} ORDER BY ${orderByClause} LIMIT ? OFFSET ?`,
        [...values, pageSize, offset]
      )) as OrderRow[]
    }

    const normalized = await normalizeOrderRows(orders)
    return { list: normalized, total }
  } catch (error) {
    logger.error('[订单查询] 数据库错误:', { error: getErrorMessage(error) })
    const err = new Error('获取订单列表失败') as Error & { code?: number }
    err.code = 500
    throw err
  }
}

// ============ 用户端交单（submitted 正交标记） ============

/**
 * 批量交单：把本人待审核且未交单的有效订单标记为已交单。
 *
 * 双模式（二选一，都传时 orderIds 优先）：
 * - orderIds：指定式，零星小批量
 * - excludeIds：排除式（主路径），本人全部待交单刨掉例外
 *
 * 复合码订单必须在 remarks 中逐单提供非空备注，否则整批拒绝：
 * 复合码一次点击完成多个子任务，子任务名称只有用户自己知道，缺备注无法收单核对。
 * 备注与交单标记在同一事务内写入 orders.remark（收单页与导出直接读取该列）。
 *
 * 事务内 SELECT ... FOR UPDATE 锁定候选行后再 UPDATE，以服务端当前集合为准：
 * 交单瞬间被审核/收单/删除的单自动跳过，天然幂等防竞态。
 * 返回实际交单的行（含产品名/选项），供调用方组装分组计数响应。
 */
export async function markOrdersSubmitted(input: {
  userId: string
  orderIds?: string[]
  excludeIds?: string[]
  /** 逐单备注：key=订单ID，仅对本次实际交单的订单生效 */
  remarks?: Record<string, string>
}): Promise<Array<Pick<OrderRow, 'id' | 'productName' | 'optionLabel'>>> {
  const useInclude = Array.isArray(input.orderIds) && input.orderIds.length > 0
  const remarks = input.remarks || {}
  const remarkOf = (orderId: string): string => String(remarks[orderId] ?? '').trim()

  return withTransaction(async (conn) => {
    const conditions = ['userId = ?', 'deleted = 0', "status = 'pending'", 'submitted = 0']
    const values: unknown[] = [input.userId]
    if (useInclude) {
      conditions.push(`id IN (${input.orderIds!.map(() => '?').join(', ')})`)
      values.push(...input.orderIds!)
    } else if (Array.isArray(input.excludeIds) && input.excludeIds.length > 0) {
      conditions.push(`id NOT IN (${input.excludeIds.map(() => '?').join(', ')})`)
      values.push(...input.excludeIds)
    }

    type SubmissionCandidate = Pick<OrderRow, 'id' | 'productName' | 'optionLabel'> & {
      isCompoundCode?: unknown
    }
    const [candidateRows] = await conn.query(
      `SELECT id, productName, optionLabel, isCompoundCode FROM orders WHERE ${conditions.join(' AND ')} ORDER BY createdAt ASC FOR UPDATE`,
      values
    )
    const candidates = candidateRows as SubmissionCandidate[]
    if (candidates.length === 0) return []

    // 复合码订单缺备注直接拒绝：在事务内、标记前拦截，整批不落库
    const missingRemark = candidates.some(
      (row) => (row.isCompoundCode === 1 || row.isCompoundCode === true) && !remarkOf(row.id)
    )
    if (missingRemark) {
      throwBadRequest('复合码产品必须逐条填写备注后才能交单，请前往交单群完成复合码产品交单')
    }

    const ids = candidates.map((row) => row.id)
    await conn.query(
      `UPDATE orders SET submitted = 1, submittedAt = NOW()
       WHERE id IN (${ids.map(() => '?').join(', ')}) AND submitted = 0 AND status = 'pending' AND deleted = 0`,
      ids
    )

    // 备注只写在候选集合内的订单上，与交单标记同事务提交；空备注不覆盖已有内容
    for (const row of candidates) {
      const remark = remarkOf(row.id)
      if (!remark) continue
      await conn.query('UPDATE orders SET remark = ? WHERE id = ?', [remark, row.id])
    }

    return candidates
  })
}

/**
 * 撤回交单（单条/批量）与「一键撤销」共用同一套落库入口 revokeSubmittedOrdersTx：
 * 收单记录、审核痕迹、佣金/结算/资金流程任一命中都不撤销，避免两条通道口径分叉。
 */

// ============ 交单中心「一键撤销」：待收单整页回退到待交单 ============

/** 撤销判定所需的最小订单视图：只读判定列，不含金额/客户等展示字段 */
export interface RevokeCandidateRow {
  id: string
  status: OrderRow['status']
  submitted: boolean
  reviewedAt?: string | null
  rejectReason?: string | null
  settledAt?: string | null
  addedToPaymentAt?: string | null
  payoutBatchId?: string | null
}

/**
 * 一键撤销的候选订单：本人 + 未删除，一次 IN 查询取回。
 * 已收单 / 佣金结算 / 审核痕迹的拦截判定在服务层完成，
 * 真正落库前还会在事务内按同一口径再复核一次（见 revokeSubmittedOrdersTx）。
 */
export async function readOrdersForRevoke(
  userId: string,
  orderIds: string[]
): Promise<RevokeCandidateRow[]> {
  const ids = [...new Set(orderIds.filter(Boolean))]
  if (ids.length === 0) return []
  const rows = (await query(
    `SELECT id, status, submitted, reviewedAt, rejectReason, settledAt, addedToPaymentAt, payoutBatchId
     FROM orders WHERE userId = ? AND deleted = 0 AND id IN (${ids.map(() => '?').join(', ')})`,
    [userId, ...ids]
  )) as Array<Omit<RevokeCandidateRow, 'submitted'> & { submitted?: unknown }>
  return rows.map(row => ({
    ...row,
    submitted: row.submitted === 1 || row.submitted === true,
  }))
}

/**
 * 一键撤销（事务）：整批「已交单且未收单、未进入佣金/结算/审核流程」的订单回到未交单。
 *
 * UPDATE 自带全量复核条件：服务层判定与落库之间新写入的收单/佣金/结算记录会让该单自然落选，
 * 杜绝「已收单却被撤销」；单条 UPDATE 保证整批原子生效，任一行不满足只会少改不会错改。
 * 幂等：重复点击时 submitted 已为 0，命中 0 行，无任何副作用。
 * @returns 实际撤销条数（affectedRows）
 */
export async function revokeSubmittedOrdersTx(
  userId: string,
  orderIds: string[]
): Promise<number> {
  const ids = [...new Set(orderIds.filter(Boolean))]
  if (ids.length === 0) return 0

  return withTransaction(async (conn) => {
    const [result] = await conn.query(
      `UPDATE orders o SET o.submitted = 0, o.submittedAt = NULL
       WHERE o.userId = ? AND o.id IN (${ids.map(() => '?').join(', ')})
         AND o.deleted = 0 AND o.submitted = 1 AND o.status = 'pending'
         AND o.reviewedAt IS NULL AND o.rejectReason IS NULL
         AND o.settledAt IS NULL AND o.addedToPaymentAt IS NULL AND o.payoutBatchId IS NULL
         AND NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)
         AND NOT EXISTS (SELECT 1 FROM commissions c WHERE c.orderId = o.id)
         AND NOT EXISTS (SELECT 1 FROM settlement_items si WHERE si.orderId = o.id)
         AND NOT EXISTS (SELECT 1 FROM commission_settlements cs WHERE cs.orderId = o.id)`,
      [userId, ...ids]
    )
    return Number((result as { affectedRows?: number }).affectedRows) || 0
  })
}

/**
 * 交单保质期惰性清理：超期（默认 3 天）未交单的待审核订单自动软删进回收站。
 *
 * - 排除已收单订单（NOT EXISTS receipts）：收单是平台已确认的单，绝不因未点交单被清
 * - createdAt/updatedAt 双时间判定：回收站恢复会刷新 updatedAt，恢复的单保质期重新计算
 * - 软删与手动删除同口径（释放去重键、不归还库存），可恢复、超期回收站自动彻底清除
 * - 传 userId 时只清理该用户（用户端触发）；不传则全量（管理端每日收单页触发）
 * 幂等：重复执行只影响新增超期单，已删除的不会重复处理。
 */
export async function softDeleteStaleUnsubmittedOrders(
  staleBefore: string,
  userId?: string
): Promise<number> {
  const conditions = [
    'o.deleted = 0',
    "o.status = 'pending'",
    'o.submitted = 0',
    'o.createdAt < ?',
    'o.updatedAt < ?',
    'NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)',
  ]
  const values: unknown[] = [staleBefore, staleBefore]
  if (userId) {
    conditions.push('o.userId = ?')
    values.push(userId)
  }

  const result = (await query(
    `UPDATE orders o SET o.deleted = 1, o.deletedAt = NOW(), o.dedupeKey = NULL, o.compoundDedupeKey = NULL
     WHERE ${conditions.join(' AND ')}`,
    values
  )) as { affectedRows?: number }
  return Number(result?.affectedRows) || 0
}

/**
 * 交单中心汇总计数（菜单角标/页签计数）：
 * 未交单（待审核且未交单）/ 待收单（已交单未收单）/ 已收单。
 */
export async function readSubmissionSummary(
  userId: string
): Promise<{ unsubmitted: number; pendingReceipt: number; received: number }> {
  const row = (await queryOne(
    `SELECT
       SUM(CASE WHEN o.status = 'pending' AND o.submitted = 0 THEN 1 ELSE 0 END) AS unsubmitted,
       SUM(CASE WHEN o.submitted = 1 AND o.status <> 'rejected' AND r.orderId IS NULL THEN 1 ELSE 0 END) AS pendingReceipt,
       SUM(CASE WHEN r.orderId IS NOT NULL THEN 1 ELSE 0 END) AS received
     FROM orders o
     LEFT JOIN daily_order_receipts r ON r.orderId = o.id
     WHERE o.deleted = 0 AND o.status <> 'merged' AND o.userId = ?`,
    [userId]
  )) as { unsubmitted?: number | string | null; pendingReceipt?: number | string | null; received?: number | string | null } | null

  return {
    unsubmitted: Number(row?.unsubmitted) || 0,
    pendingReceipt: Number(row?.pendingReceipt) || 0,
    received: Number(row?.received) || 0,
  }
}

/** 交单中心日历的按天单量：只返回有单的日期 */
export interface SubmissionCalendarDayCount {
  date: string
  count: number
}

/**
 * 交单中心日历按天聚合（用户端日期选择器角标）。
 *
 * - 只统计当前用户自己的订单，条件与列表页签口径一致：
 *   待收单 = 已交单未收单（按 submittedAt 归日），已收单 = 有收单记录（按 markedAt 归日）；
 * - DATETIME 存北京时间墙钟，直接 DATE_FORMAT 归日，不做 UTC 换算，与列表日期筛选同一口径；
 * - 时间范围由调用方按自然日闭区间传入（服务端限制跨度），避免一次扫全历史；
 * - 只返回有单的日期，0 单日期不产生行，前端据此决定是否展示角标。
 */
export async function readSubmissionCalendarCounts(params: {
  userId: string
  tab: 'pendingReceipt' | 'received'
  start: string
  end: string
}): Promise<SubmissionCalendarDayCount[]> {
  const { userId, tab, start, end } = params
  const startAt = `${start} 00:00:00`
  const endAt = `${end} 00:00:00`

  const rows = tab === 'pendingReceipt'
    ? ((await query(
        `SELECT DATE_FORMAT(o.submittedAt, '%Y-%m-%d') AS date, COUNT(1) AS count
         FROM orders o
         WHERE o.deleted = 0 AND o.status <> 'merged' AND o.userId = ?
           AND o.submitted = 1
           AND o.status <> 'rejected'
           AND o.submittedAt >= ? AND o.submittedAt < DATE_ADD(?, INTERVAL 1 DAY)
           AND NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)
         GROUP BY date
         ORDER BY date ASC`,
        [userId, startAt, endAt]
      )) as Array<{ date?: string | null; count?: number | string | null }>)
    : ((await query(
        `SELECT DATE_FORMAT(r.markedAt, '%Y-%m-%d') AS date, COUNT(1) AS count
         FROM daily_order_receipts r
         JOIN orders o ON o.id = r.orderId
         WHERE o.deleted = 0 AND o.status <> 'merged' AND o.userId = ?
           AND r.markedAt >= ? AND r.markedAt < DATE_ADD(?, INTERVAL 1 DAY)
         GROUP BY date
         ORDER BY date ASC`,
        [userId, startAt, endAt]
      )) as Array<{ date?: string | null; count?: number | string | null }>)

  return rows
    .filter((row): row is { date: string; count?: number | string | null } => !!row?.date)
    .map((row) => ({ date: String(row.date), count: Number(row.count) || 0 }))
    .filter((row) => row.count > 0)
}
