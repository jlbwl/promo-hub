
import logger from '../utils/logger.js'
import { getErrorMessage } from '@promo/shared'
import type { OrderStats } from '@promo/shared'
import { query, queryOne, withTransaction } from '../db.js'
import type { OrderRow } from '../data-memory.js'

export async function readOrders(): Promise<OrderRow[]> {
  // 被合并去重的重复单不参与列表/统计/销量等任何读取路径
  return (await query("SELECT * FROM orders WHERE deleted = 0 AND status <> 'merged' ORDER BY createdAt DESC")) as OrderRow[]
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
  return (await queryOne('SELECT * FROM orders WHERE id = ? AND deleted = 0', [id])) as OrderRow | null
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
    SUM(CASE WHEN status = 'settled' THEN productPrice ELSE 0 END) as settledAmount,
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
  return queryOne<OrderRow>(
    `SELECT id, userName, productName, productPrice, status, createdAt
     FROM orders
     WHERE deleted = 0 AND id <> ? AND userPhone = ? AND productId = ?
       AND status IN ('approved','pending_payment','settled')
     ORDER BY createdAt DESC LIMIT 1`,
    [excludeOrderId, userPhone, productId]
  )
}

/**
 * M1：批量标记列表中的重单（同客户手机号 + 同产品，有效订单 ≥2 笔）
 */
async function markDuplicateOrders(orders: OrderRow[]): Promise<OrderRow[]> {
  const keys: [string, string][] = []
  for (const order of orders) {
    if (order.userPhone && order.productId) {
      keys.push([order.userPhone, order.productId])
    }
  }
  if (keys.length === 0) return orders

  const placeholders = keys.map(() => '(?, ?)').join(', ')
  const rows = (await query(
    `SELECT userPhone, productId, COUNT(*) AS cnt FROM orders
     WHERE deleted = 0 AND status <> 'rejected' AND status <> 'merged'
       AND (userPhone, productId) IN (${placeholders})
     GROUP BY userPhone, productId`,
    keys.flat()
  )) as { userPhone: string; productId: string; cnt: number | string }[]

  const counts = new Map<string, number>()
  rows.forEach((row) => counts.set(`${row.userPhone}::${row.productId}`, Number(row.cnt) || 0))

  return orders.map((order) => {
    const key = order.userPhone && order.productId ? `${order.userPhone}::${order.productId}` : ''
    const validCount = key ? (counts.get(key) || 0) : 0
    // 同客户同产品有效订单 ≥2 笔即视为重单（已驳回/已删除不计，仅提示不阻断）
    const duplicate = order.status !== 'rejected' && validCount >= 2
    return { ...order, duplicate }
  })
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
    SUM(CASE WHEN status = 'settled' THEN productPrice ELSE 0 END) as settledAmount,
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
  let sql = 'SELECT * FROM orders WHERE deleted = 1 ORDER BY deletedAt DESC'
  if (userId) {
    sql = 'SELECT * FROM orders WHERE deleted = 1 AND userId = ? ORDER BY deletedAt DESC'
    params.push(userId)
  }
  return (await query(sql, params)) as OrderRow[]
}

export async function writeOrders(orders: OrderRow[]): Promise<void> {
  for (const o of orders) {
    const existing = await queryOne('SELECT id FROM orders WHERE id = ?', [o.id])
    if (existing) {
      await query(
        `UPDATE orders SET productId=?, userId=?, managerId=?, employeeId=?, productName=?, productPrice=?, optionLabel=?, redirectUrl=?, userName=?, userPhone=?, teamName=?, fundAccount=?, status=?, reviewedAt=?, rejectReason=?, addedToPaymentAt=?, settledAt=?, transferredFromManager=?, transferredAt=?, managedBy=? WHERE id=?`,
        [o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager', o.id]
      )
    } else {
      await query(
        `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, optionLabel, redirectUrl, userName, userPhone, teamName, fundAccount, status, reviewedAt, rejectReason, addedToPaymentAt, settledAt, transferredFromManager, transferredAt, managedBy, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.fundAccount || '', o.status || 'pending', o.reviewedAt || null, o.rejectReason || '', o.addedToPaymentAt || null, o.settledAt || null, o.transferredFromManager || '', o.transferredAt || null, o.managedBy || 'manager']
      )
    }
  }
}

export async function insertOrder(o: OrderRow): Promise<void> {
  await query(
    `INSERT INTO orders (id, productId, userId, managerId, employeeId, productName, productPrice, optionLabel, redirectUrl, userName, userPhone, teamName, status, dedupeKey, mergedIntoId, mergedAt, mergedCount, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [o.id, o.productId || '', o.userId || '', o.managerId || '', o.employeeId || '', o.productName || '', o.productPrice || 0, o.optionLabel || '', o.redirectUrl || '', o.userName || '', o.userPhone || '', o.teamName || '', o.status || 'pending', o.dedupeKey || null, o.mergedIntoId || null, o.mergedAt || null, o.mergedCount || 0]
  )
}

/**
 * 按去重键查询待审核主记录（唯一索引保证同键至多一条）
 */
export async function findPendingOrderByDedupeKey(dedupeKey: string): Promise<OrderRow | null> {
  if (!dedupeKey) return null
  return queryOne<OrderRow>(
    "SELECT * FROM orders WHERE dedupeKey = ? AND status = 'pending' AND deleted = 0 LIMIT 1",
    [dedupeKey]
  )
}

/**
 * 主记录合并计数 +1（合并了几条重复单）
 */
export async function incrementOrderMergedCount(id: string): Promise<void> {
  await query('UPDATE orders SET mergedCount = COALESCE(mergedCount, 0) + 1 WHERE id = ?', [id])
}

/**
 * 将一条待审核订单标记为已合并，并指向主记录（不物理删除，保留追溯）
 */
export async function applyOrderMerge(orderId: string, masterId: string): Promise<void> {
  await query(
    "UPDATE orders SET status = 'merged', mergedIntoId = ?, mergedAt = NOW(), dedupeKey = NULL WHERE id = ?",
    [masterId, orderId]
  )
}

/**
 * orders 表允许动态 UPDATE 的字段白名单（与 writeOrders 全量更新列保持一致）。
 * 防止调用方意外传入任意 key 拼接进 SQL（mass assignment / SQL 注入纵深防御）。
 */
const ORDER_MUTABLE_FIELDS = new Set([
  'productId', 'userId', 'managerId', 'employeeId', 'productName', 'productPrice',
  'optionLabel', 'redirectUrl', 'userName', 'userPhone', 'teamName', 'fundAccount',
  'status', 'reviewedAt', 'rejectReason', 'addedToPaymentAt', 'settledAt',
  'transferredFromManager', 'transferredAt', 'managedBy',
])

export async function updateOrder(id: string, fields: object): Promise<void> {
  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (key === 'id' || !ORDER_MUTABLE_FIELDS.has(key)) continue
    sets.push(`${key} = ?`)
    values.push(val ?? null)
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
  stockRestoreProductId?: string
): Promise<boolean> {
  return withTransaction(async (conn) => {
    // 审核/驳回后不再处于待审核，释放去重键，允许后续同四要素的新单重新成为主记录
    const sets: string[] = ['status = ?', 'dedupeKey = NULL']
    const values: unknown[] = [nextStatus]
    for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
      if (key === 'id' || key === 'status' || !ORDER_MUTABLE_FIELDS.has(key)) continue
      sets.push(`${key} = ?`)
      values.push(val ?? null)
    }
    values.push(orderId, expectedStatus)
    const [result] = await conn.query(
      `UPDATE orders SET ${sets.join(', ')} WHERE id = ? AND status = ?`,
      values
    )
    if ((result as { affectedRows?: number }).affectedRows === 0) return false

    if (commissionInsert) {
      await conn.query(
        `INSERT INTO commissions (id, orderId, userId, managerId, productName, amount, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          commissionInsert.id,
          commissionInsert.orderId || '',
          commissionInsert.userId || '',
          commissionInsert.managerId || '',
          commissionInsert.productName || '',
          commissionInsert.amount || 0,
          commissionInsert.status || 'pending',
        ]
      )
    }

    if (stockRestoreProductId) {
      await conn.query(
        'UPDATE products SET stock = COALESCE(stock, 0) + 1, updatedAt = NOW() WHERE id = ?',
        [stockRestoreProductId]
      )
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
    const [result] = await conn.query(
      'UPDATE orders SET status = ?, settledAt = ? WHERE id = ? AND status = ?',
      ['settled', settledAt, orderId, 'pending_payment']
    )
    if ((result as { affectedRows?: number }).affectedRows === 0) return false

    if (commissionId) {
      await conn.query(
        'UPDATE commissions SET status = ?, paidAt = ? WHERE id = ?',
        ['paid', paidAt || settledAt, commissionId]
      )
    }
    return true
  })
}

export async function deleteOrder(id: string): Promise<void> {
  // 软删时释放去重键，避免已删除订单占用同键待审核主记录的唯一位置
  await query('UPDATE orders SET deleted = 1, deletedAt = NOW(), dedupeKey = NULL WHERE id = ?', [id])
}

export async function restoreOrder(id: string, dedupeKey: string | null = null): Promise<void> {
  await query('UPDATE orders SET deleted = 0, deletedAt = NULL, dedupeKey = ? WHERE id = ?', [dedupeKey, id])
}

/** 物理删除订单（仅回收站中已软删除且未进入结算流程的订单可被永久删除），不可恢复 */
export async function purgeOrder(id: string): Promise<void> {
  await query(
    "DELETE FROM orders WHERE id = ? AND deleted = 1 AND status NOT IN ('approved','pending_payment','settled')",
    [id]
  )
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
    whereConditions.push('(productName LIKE ? OR optionLabel LIKE ? OR userName LIKE ? OR userPhone LIKE ?)')
    values.push(
      `%${params.keyword}%`,
      `%${params.keyword}%`,
      `%${params.keyword}%`,
      `%${params.keyword}%`
    )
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
        `SELECT * FROM orders WHERE ${whereClause} ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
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
      productPrice: Number(order.productPrice) || 0,
      teamName: order.teamName || usersMap.get(order.userId) || '',
    }))

    // M1：标记同客户同产品的重单（不阻断，仅用于列表提示）
    const list = await markDuplicateOrders(normalized)

    return { list, total }
  } catch (error) {
    logger.error('[订单查询] 数据库错误:', { error: getErrorMessage(error) })
    const err = new Error('获取订单列表失败') as Error & { code?: number }
    err.code = 500
    throw err
  }
}
