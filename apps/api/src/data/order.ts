
import logger from '../utils/logger.js'
import { getErrorMessage } from '@promo/shared'
import type { OrderStats } from '@promo/shared'
import { query, queryOne, withTransaction } from '../db.js'
import { likeContains } from '../utils/like.js'
import { readYuan, toCents } from '../utils/moneyDualWrite.js'
import type { OrderRow } from '../data-memory.js'
import { settleReferralForOrderTx } from './referralSettlement.js'

type TxConn = Parameters<Parameters<typeof withTransaction>[0]>[0]

/** 数据库原始行：额外携带分镜像列 */
type OrderDbRow = OrderRow & { productPriceCents?: number | string | null }

// 显式列名：避免 SELECT * 随迁移新增列被动改变返回结构；
// productPrice 为 DECIMAL，mysql2 默认返回字符串，读取时统一归一为 number。
const ORDER_COLUMNS =
  'id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, optionLabel, remark, redirectUrl, ' +
  'userName, userPhone, teamName, fundAccount, status, reviewedAt, rejectReason, addedToPaymentAt, ' +
  'settledAt, transferredFromManager, transferredAt, managedBy, createdAt, updatedAt, deleted, ' +
  'deletedAt, dedupeKey, compoundDedupeKey, mergedIntoId, mergedAt, mergedCount, payoutBatchId, stockDeducted, completedAt, isCompoundCode'
const ORDER_SELECT = `SELECT ${ORDER_COLUMNS} FROM orders`

function normalizeOrderRow(row: OrderDbRow): OrderRow {
  const { productPriceCents, ...rest } = row
  const rawCompound = (row as { isCompoundCode?: unknown }).isCompoundCode
  return {
    ...rest,
    productPrice: readYuan(productPriceCents, row.productPrice),
    isCompoundCode: rawCompound === 1 || rawCompound === true,
  }
}

/** 动态 SET 时同步维护分镜像列 */
function pushMoneyMirror(key: string, val: unknown, sets: string[], values: unknown[]): void {
  if (key !== 'productPrice') return
  sets.push('productPriceCents = ?')
  values.push(toCents(val))
}

export async function readOrders(): Promise<OrderRow[]> {
  // 被合并去重的重复单不参与列表/统计/销量等任何读取路径
  const rows = (await query(
    `${ORDER_SELECT} WHERE deleted = 0 AND status <> 'merged' ORDER BY createdAt DESC`
  )) as OrderRow[]
  return rows.map(normalizeOrderRow)
}

/**
 * 佣金数据备份导出：keyset（createdAt + id 游标）倒序分页读取全部有效订单。
 * 不做 OFFSET、不重复统计总数，避免深分页与全表载入内存；
 * teamName 缺失的历史订单用 users.teamName 兜底，与列表口径保持一致。
 */
export async function readOrdersForExport(
  cursor?: { createdAt: string | Date; id: string },
  limit = 200
): Promise<Array<OrderRow & { userTeamName?: string | null }>> {
  const conditions = ['o.deleted = 0', "o.status <> 'merged'"]
  const values: unknown[] = []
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

  return rows.map((row) => ({
    ...normalizeOrderRow(row),
    userTeamName: row.userTeamName,
  }))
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
 */
export async function findDuplicateOrder(
  userPhone: string,
  productId: string,
  excludeOrderId: string
): Promise<OrderRow | null> {
  const row = await queryOne<OrderDbRow>(
    `SELECT id, userName, productName, productPrice, productPriceCents, status, createdAt
     FROM orders
     WHERE deleted = 0 AND id <> ? AND userPhone = ? AND productId = ?
       AND status IN ('approved','pending_payment','settled')
     ORDER BY createdAt DESC LIMIT 1`,
    [excludeOrderId, userPhone, productId]
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 用户/员工维度的订单统计（M26）：直接聚合 SQL，避免读取全部订单后在内存过滤
 */
export async function getUserOrderStats(userId: string, employeeId?: string): Promise<OrderStats> {
  const where = employeeId ? 'employeeId = ?' : 'userId = ?'
  const params = [employeeId || userId]
  const sql = `SELECT
    COUNT(*) as total,
    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
    SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved,
    SUM(CASE WHEN status = 'pending_payment' THEN 1 ELSE 0 END) as pendingPayment,
    SUM(CASE WHEN status = 'settled' THEN 1 ELSE 0 END) as settled,
    SUM(CASE WHEN status = 'settled' THEN COALESCE(productPriceCents, ROUND(productPrice * 100)) ELSE 0 END) / 100 as settledAmount,
    SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected
  FROM orders WHERE deleted = 0 AND status <> 'merged' AND ${where}`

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
        `UPDATE orders SET productId=?, userId=?, managerId=?, employeeId=?, productName=?, productPrice=?, productPriceCents=?, optionLabel=?, redirectUrl=?, userName=?, userPhone=?, teamName=?, fundAccount=?, status=?, reviewedAt=?, rejectReason=?, addedToPaymentAt=?, settledAt=?, transferredFromManager=?, transferredAt=?, managedBy=?, stockDeducted=?, isCompoundCode=?, compoundDedupeKey=? WHERE id=?`,
        [o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager', o.stockDeducted ?? null, o.isCompoundCode ? 1 : 0, o.compoundDedupeKey || null, o.id]
      )
    } else {
      await query(
        `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, optionLabel, redirectUrl, userName, userPhone, teamName, fundAccount, status, reviewedAt, rejectReason, addedToPaymentAt, settledAt, transferredFromManager, transferredAt, managedBy, isCompoundCode, compoundDedupeKey, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager', o.isCompoundCode ? 1 : 0, o.compoundDedupeKey || null]
      )
    }
  }
}

export async function insertOrder(o: OrderRow, conn?: TxConn): Promise<void> {
  const sql = `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, productPriceCents, optionLabel, redirectUrl, userName, userPhone, teamName, status, dedupeKey, compoundDedupeKey, mergedIntoId, mergedAt, mergedCount, stockDeducted, isCompoundCode, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`
  const params = [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, toCents(o.productPrice), o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.status || 'pending', o.dedupeKey || null, o.compoundDedupeKey || null, o.mergedIntoId || null, o.mergedAt || null, o.mergedCount || 0, o.stockDeducted ?? 0, o.isCompoundCode ? 1 : 0]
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
 * 按复合码落库幂等键查询已存在的订单（唯一索引保证同键至多一条）。
 * 命中说明本次是重复点击，直接返回已有订单，不重复扣库存。
 */
export async function findOrderByCompoundDedupeKey(
  compoundDedupeKey: string
): Promise<OrderRow | null> {
  if (!compoundDedupeKey) return null
  const row = await queryOne<OrderRow>(
    `${ORDER_SELECT} WHERE compoundDedupeKey = ? AND deleted = 0 LIMIT 1`,
    [compoundDedupeKey]
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 复合码 180 秒窗口：同账号 + 同产品 + 同选项在窗口内是否已有订单。
 * 用于防止「提交成功后」的重复点击，与客户端幂等键互补。
 */
export async function findRecentOrderForCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  withinSeconds: number
}): Promise<OrderRow | null> {
  const row = await queryOne<OrderDbRow>(
    `${ORDER_SELECT}
     WHERE deleted = 0
       AND status <> 'merged'
       AND userId = ? AND productId = ? AND optionLabel = ?
       AND createdAt >= DATE_SUB(NOW(), INTERVAL ? SECOND)
     ORDER BY createdAt DESC
     LIMIT 1`,
    [params.userId, params.productId, params.optionLabel, params.withinSeconds]
  )
  return row ? normalizeOrderRow(row) : null
}

/**
 * 统计复合码窗口内其它订单数量（用于结算侧重复单告警）。
 * 不阻断业务，仅作为并发重复点击的事后告警信号。
 */
export async function countOrdersInCompoundWindow(params: {
  userId: string
  productId: string
  optionLabel: string
  withinSeconds: number
  excludeOrderId: string
}): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM orders
     WHERE deleted = 0 AND status <> 'merged'
       AND userId = ? AND productId = ? AND optionLabel = ?
       AND id <> ? AND createdAt >= DATE_SUB(NOW(), INTERVAL ? SECOND)`,
    [
      params.userId,
      params.productId,
      params.optionLabel,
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

/**
 * 订单结算（事务）：条件更新订单为已结算 + 同步佣金为已发放，原子提交
 * 订单状态条件更新未命中（并发下已结算）时回滚并返回 false
 */
export async function applyOrderSettlement(
  orderId: string,
  settledAt: string,
  commissionId?: string,
  paidAt?: string
): Promise<boolean> {
  return withTransaction(async (conn) => {
    // 已进入预付/尾款分期流程的订单只能由 syncOrderSettledTx 置为 settled，
    // 避免旧批次到账确认绕过「预付 + 尾款都打完」的判定。
    const [result] = await conn.query(
      `UPDATE orders SET status = ?, settledAt = ?
       WHERE id = ? AND status = ?
         AND NOT EXISTS (SELECT 1 FROM commission_settlements cs WHERE cs.orderId = orders.id)`,
      ['settled', settledAt, orderId, 'pending_payment']
    )
    if ((result as { affectedRows?: number }).affectedRows === 0) return false

    if (commissionId) {
      await conn.query(
        'UPDATE commissions SET status = ?, paidAt = ? WHERE id = ?',
        ['paid', paidAt || settledAt, commissionId]
      )
    }
    await settleReferralForOrderTx(conn, orderId)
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
  const sql = 'UPDATE orders SET deleted = 0, deletedAt = NULL, dedupeKey = ? WHERE id = ?'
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
  /** 审核日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  reviewedStartDate?: string
  reviewedEndDate?: string
  /** 做单日期范围（YYYY-MM-DD，自然日闭区间，Asia/Shanghai） */
  createdStartDate?: string
  createdEndDate?: string
  page?: number
  pageSize?: number
}): Promise<{ list: OrderRow[]; total: number }> {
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
    // 产品名称列同时展示通用名称（productName）与具体产品名（optionLabel），关键词需同时覆盖两者
    whereConditions.push(
      "(productName LIKE ? ESCAPE '!' OR optionLabel LIKE ? ESCAPE '!' OR userName LIKE ? ESCAPE '!' OR userPhone LIKE ? ESCAPE '!')"
    )
    const like = likeContains(params.keyword)
    values.push(like, like, like, like)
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
  if (params.onlyDuplicate) {
    // 只看重单：筛选被自动合并过的待审核主记录（mergedCount > 0），
    // 与状态、关键词、做单/审核日期、经理归属等条件 AND 叠加；分页与 COUNT 共用同一条件
    whereConditions.push('mergedCount > 0')
  }

  const whereClause = whereConditions.join(' AND ')

  const page = Math.max(1, parseInt(String(params.page || 1), 10))
  const pageSize = Math.min(100, Math.max(1, parseInt(String(params.pageSize || 20), 10)))
  const offset = (page - 1) * pageSize

  try {
    const countResult = (await queryOne(
      `SELECT COUNT(1) as total FROM orders WHERE ${whereClause}`,
      values
    )) as { total?: number | string } | null
    const total = Number(countResult?.total) || 0

    let orders: OrderRow[] = []
    if (total > 0) {
      orders = (await query(
        `${ORDER_SELECT} WHERE ${whereClause} ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
        [...values, pageSize, offset]
      )) as OrderRow[]
    }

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

    const normalized = orders.map(order => ({
      ...order,
      productPrice: readYuan((order as OrderDbRow).productPriceCents, order.productPrice),
      teamName: order.teamName || usersMap.get(order.userId) || '',
    }))

    return { list: normalized, total }
  } catch (error) {
    logger.error('[订单查询] 数据库错误:', { error: getErrorMessage(error) })
    const err = new Error('获取订单列表失败') as Error & { code?: number }
    err.code = 500
    throw err
  }
}
