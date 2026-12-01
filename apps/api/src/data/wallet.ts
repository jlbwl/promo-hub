import type { PoolConnection } from 'mysql2/promise'
import { query, queryOne } from '../db.js'
import { likeContains } from '../utils/like.js'

type TxConn = PoolConnection

export interface UserWalletRow {
  userId: string
  availableCents: number | string
  pendingCents: number | string
  frozenCents: number | string
  withdrawnCents: number | string
  version: number | string
  updatedAt: string | Date
}

export interface WalletRecordRow {
  id: string
  userId: string
  type: string
  direction: number
  amountCents: number | string
  status: string
  settleDate: string | Date | null
  orderId: string
  inviteeId: string
  inviteRelationId: string
  rateBps: number | string
  isShadow: number | boolean
  idempotencyKey: string
  remark: string
  createdBy: string
  createdAt: string | Date
  calcSnapshot?: unknown
}

export interface WithdrawApplyRow {
  id: string
  userId: string
  amountCents: number | string
  status: string
  customerId: string
  payMethodSnapshot: string
  accountNameSnapshot: string
  accountNameEnc: string | null
  accountNoMasked: string
  accountNoEnc: string | null
  batchId: string
  idempotencyKey: string
  appliedAt: string | Date
  reviewedBy: string
  reviewedAt: string | Date | null
  paidAt: string | Date | null
  voucherUrl: string
  failReason: string
  createdAt: string | Date
}

export interface WithdrawBatchRow {
  id: string
  batchNo: string
  settleDate: string | Date
  totalCents: number | string
  userCount: number | string
  status: string
  createdBy: string
  createdAt: string | Date
  exportedAt: string | Date | null
  completedAt: string | Date | null
}

const toInt = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 所有钱包余额变更统一走本模块的增量语句，禁止「先读后写整值」。
 * 每个 UPDATE 都带 userId 条件并递增 version，便于对账与后续乐观锁扩展。
 * referral.ts / referralSettlement.ts 的余额增减也已委托到本模块，不再直接 UPDATE user_wallet。
 */
async function bumpWalletTx(
  conn: TxConn,
  userId: string,
  setSql: string,
  params: unknown[]
): Promise<void> {
  await conn.query(
    `UPDATE user_wallet
        SET ${setSql}, version = version + 1, updatedAt = NOW()
      WHERE userId = ?`,
    [...params, userId]
  )
}

export async function readUserWallet(userId: string): Promise<UserWalletRow | null> {
  return queryOne<UserWalletRow>('SELECT * FROM user_wallet WHERE userId = ? LIMIT 1', [userId])
}

export async function ensureUserWalletTx(conn: TxConn, userId: string): Promise<void> {
  await conn.query('INSERT IGNORE INTO user_wallet (userId) VALUES (?)', [userId])
}

export async function lockUserWalletTx(
  conn: TxConn,
  userId: string
): Promise<UserWalletRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM user_wallet WHERE userId = ? LIMIT 1 FOR UPDATE',
    [userId]
  )
  return ((rows as UserWalletRow[])[0] as UserWalletRow | undefined) || null
}

export async function movePendingToAvailableTx(
  conn: TxConn,
  userId: string,
  amountCents: number
): Promise<void> {
  await bumpWalletTx(
    conn,
    userId,
    'pendingCents = pendingCents - ?, availableCents = availableCents + ?',
    [amountCents, amountCents]
  )
}

export async function subtractWalletPendingTx(
  conn: TxConn,
  userId: string,
  amountCents: number
): Promise<void> {
  await bumpWalletTx(conn, userId, 'pendingCents = pendingCents - ?', [amountCents])
}

export async function moveAvailableToFrozenTx(
  conn: TxConn,
  userId: string,
  amountCents: number
): Promise<void> {
  await bumpWalletTx(
    conn,
    userId,
    'availableCents = availableCents - ?, frozenCents = frozenCents + ?',
    [amountCents, amountCents]
  )
}

export async function moveFrozenToWithdrawnTx(
  conn: TxConn,
  userId: string,
  amountCents: number
): Promise<void> {
  await bumpWalletTx(
    conn,
    userId,
    'frozenCents = frozenCents - ?, withdrawnCents = withdrawnCents + ?',
    [amountCents, amountCents]
  )
}

export async function moveFrozenToAvailableTx(
  conn: TxConn,
  userId: string,
  amountCents: number
): Promise<void> {
  await bumpWalletTx(
    conn,
    userId,
    'frozenCents = frozenCents - ?, availableCents = availableCents + ?',
    [amountCents, amountCents]
  )
}

export async function adjustWalletAvailableTx(
  conn: TxConn,
  userId: string,
  deltaCents: number
): Promise<void> {
  await bumpWalletTx(conn, userId, 'availableCents = availableCents + ?', [deltaCents])
}

export async function adjustWalletPendingTx(
  conn: TxConn,
  userId: string,
  deltaCents: number
): Promise<void> {
  await bumpWalletTx(conn, userId, 'pendingCents = pendingCents + ?', [deltaCents])
}

type WalletRecordFilters = {
  userId?: string
  type?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  includeShadow?: boolean
}

function buildWalletRecordWhere(params?: WalletRecordFilters): {
  where: string
  values: unknown[]
} {
  const conditions: string[] = []
  const values: unknown[] = []
  if (params?.userId) {
    conditions.push('r.userId = ?')
    values.push(params.userId)
  }
  if (params?.type) {
    conditions.push('r.type = ?')
    values.push(params.type)
  }
  if (params?.status) {
    conditions.push('r.status = ?')
    values.push(params.status)
  }
  if (!params?.includeShadow) {
    conditions.push('r.isShadow = 0')
  }
  if (params?.keyword) {
    const like = likeContains(params.keyword)
    conditions.push("(r.userId LIKE ? ESCAPE '!' OR u.phone LIKE ? ESCAPE '!' OR u.nickname LIKE ? ESCAPE '!')")
    values.push(like, like, like)
  }
  if (params?.startDate) {
    conditions.push('r.createdAt >= ?')
    values.push(`${params.startDate} 00:00:00`)
  }
  if (params?.endDate) {
    conditions.push('r.createdAt <= ?')
    values.push(`${params.endDate} 23:59:59`)
  }
  return {
    where: conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export async function readWalletRecords(params: WalletRecordFilters & {
  page: number
  pageSize: number
}): Promise<{ list: Array<WalletRecordRow & { phone: string; name: string }>; total: number }> {
  const { where, values } = buildWalletRecordWhere(params)
  const totalRow = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM wallet_record r
       LEFT JOIN users u ON u.id = r.userId${where}`,
    values
  )
  const offset = (params.page - 1) * params.pageSize
  const list = (await query(
    `SELECT r.*, COALESCE(u.phone, '') AS phone, COALESCE(u.nickname, '') AS name
       FROM wallet_record r
       LEFT JOIN users u ON u.id = r.userId${where}
      ORDER BY r.createdAt DESC, r.id DESC
      LIMIT ? OFFSET ?`,
    [...values, params.pageSize, offset]
  )) as Array<WalletRecordRow & { phone: string; name: string }>
  return { list, total: toInt(totalRow?.count) }
}

export async function readWalletUsers(params: {
  keyword?: string
  page: number
  pageSize: number
}): Promise<{
  list: Array<UserWalletRow & { phone: string; name: string }>
  total: number
}> {
  const conditions: string[] = []
  const values: unknown[] = []
  if (params.keyword) {
    const like = likeContains(params.keyword)
    conditions.push("(w.userId LIKE ? ESCAPE '!' OR u.phone LIKE ? ESCAPE '!' OR u.nickname LIKE ? ESCAPE '!')")
    values.push(like, like, like)
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
  const totalRow = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM user_wallet w
       LEFT JOIN users u ON u.id = w.userId${where}`,
    values
  )
  const offset = (params.page - 1) * params.pageSize
  const list = (await query(
    `SELECT w.*, COALESCE(u.phone, '') AS phone, COALESCE(u.nickname, '') AS name
       FROM user_wallet w
       LEFT JOIN users u ON u.id = w.userId${where}
      ORDER BY w.updatedAt DESC
      LIMIT ? OFFSET ?`,
    [...values, params.pageSize, offset]
  )) as Array<UserWalletRow & { phone: string; name: string }>
  return { list, total: toInt(totalRow?.count) }
}

export async function countUserWallets(): Promise<number> {
  const row = await queryOne<{ count: number | string }>('SELECT COUNT(1) AS count FROM user_wallet')
  return toInt(row?.count)
}

export async function findWithdrawApplyByIdempotencyKey(
  idempotencyKey: string
): Promise<WithdrawApplyRow | null> {
  return queryOne<WithdrawApplyRow>(
    'SELECT * FROM withdraw_apply WHERE idempotencyKey = ? LIMIT 1',
    [idempotencyKey]
  )
}

export async function readWithdrawApplyById(id: string): Promise<WithdrawApplyRow | null> {
  return queryOne<WithdrawApplyRow>('SELECT * FROM withdraw_apply WHERE id = ? LIMIT 1', [id])
}

export async function lockWithdrawApplyTx(
  conn: TxConn,
  id: string
): Promise<WithdrawApplyRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM withdraw_apply WHERE id = ? LIMIT 1 FOR UPDATE',
    [id]
  )
  return ((rows as WithdrawApplyRow[])[0] as WithdrawApplyRow | undefined) || null
}

export async function findWithdrawApplyByIdempotencyKeyTx(
  conn: TxConn,
  idempotencyKey: string
): Promise<WithdrawApplyRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM withdraw_apply WHERE idempotencyKey = ? LIMIT 1',
    [idempotencyKey]
  )
  return ((rows as WithdrawApplyRow[])[0] as WithdrawApplyRow | undefined) || null
}

export async function countApprovedUnbatchedApplies(): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    "SELECT COUNT(1) AS count FROM withdraw_apply WHERE status = 'approved' AND batchId = ''"
  )
  return toInt(row?.count)
}

export async function insertWithdrawApplyIgnoreTx(
  conn: TxConn,
  input: {
    id: string
    userId: string
    amountCents: number
    customerId: string
    payMethodSnapshot: string
    accountNameSnapshot: string
    accountNameEnc: string
    accountNoMasked: string
    accountNoEnc: string
    idempotencyKey: string
  }
): Promise<boolean> {
  const [result] = (await conn.query(
    `INSERT IGNORE INTO withdraw_apply
       (id, userId, amountCents, status, customerId, payMethodSnapshot, accountNameSnapshot,
        accountNameEnc, accountNoMasked, accountNoEnc, batchId, idempotencyKey,
        appliedAt, createdAt, updatedAt)
     VALUES (?, ?, ?, 'applied', ?, ?, ?, ?, ?, ?, '', ?, NOW(), NOW(), NOW())`,
    [
      input.id,
      input.userId,
      input.amountCents,
      input.customerId,
      input.payMethodSnapshot,
      input.accountNameSnapshot,
      input.accountNameEnc,
      input.accountNoMasked,
      input.accountNoEnc,
      input.idempotencyKey,
    ]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

async function updateWithdrawApplyTx(
  conn: TxConn,
  sql: string,
  params: unknown[]
): Promise<number> {
  const [result] = await conn.query(sql, params)
  return Number((result as { affectedRows?: number }).affectedRows ?? 0)
}

export async function approveWithdrawApplyTx(
  conn: TxConn,
  id: string,
  reviewedBy: string
): Promise<number> {
  return updateWithdrawApplyTx(
    conn,
    `UPDATE withdraw_apply
        SET status = 'approved', reviewedBy = ?, reviewedAt = NOW(), updatedAt = NOW()
      WHERE id = ? AND status = 'applied'`,
    [reviewedBy, id]
  )
}

export async function cancelWithdrawApplyTx(
  conn: TxConn,
  id: string,
  reviewedBy: string,
  failReason = ''
): Promise<number> {
  return updateWithdrawApplyTx(
    conn,
    `UPDATE withdraw_apply
        SET status = 'canceled', reviewedBy = ?, reviewedAt = NOW(), failReason = ?, updatedAt = NOW()
      WHERE id = ? AND status = 'applied'`,
    [reviewedBy, failReason, id]
  )
}

export async function payWithdrawApplyTx(
  conn: TxConn,
  id: string,
  reviewedBy: string,
  voucherUrl: string
): Promise<number> {
  return updateWithdrawApplyTx(
    conn,
    `UPDATE withdraw_apply
        SET status = 'paid', reviewedBy = ?, reviewedAt = COALESCE(reviewedAt, NOW()),
            paidAt = NOW(), voucherUrl = ?, updatedAt = NOW()
      WHERE id = ? AND status = 'approved'`,
    [reviewedBy, voucherUrl, id]
  )
}

export async function failWithdrawApplyTx(
  conn: TxConn,
  id: string,
  reviewedBy: string,
  failReason: string
): Promise<number> {
  return updateWithdrawApplyTx(
    conn,
    `UPDATE withdraw_apply
        SET status = 'failed', reviewedBy = ?, reviewedAt = NOW(), failReason = ?, updatedAt = NOW()
      WHERE id = ? AND status = 'approved'`,
    [reviewedBy, failReason, id]
  )
}

export async function listWithdrawals(params: {
  userId?: string
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<{ list: Array<WithdrawApplyRow & { phone: string; name: string }>; total: number }> {
  const conditions: string[] = []
  const values: unknown[] = []
  if (params.userId) {
    conditions.push('a.userId = ?')
    values.push(params.userId)
  }
  if (params.status) {
    conditions.push('a.status = ?')
    values.push(params.status)
  }
  if (params.keyword) {
    const like = likeContains(params.keyword)
    conditions.push("(a.userId LIKE ? ESCAPE '!' OR u.phone LIKE ? ESCAPE '!' OR u.nickname LIKE ? ESCAPE '!')")
    values.push(like, like, like)
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
  const totalRow = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM withdraw_apply a
       LEFT JOIN users u ON u.id = a.userId${where}`,
    values
  )
  const offset = (params.page - 1) * params.pageSize
  const list = (await query(
    `SELECT a.*, COALESCE(u.phone, '') AS phone, COALESCE(u.nickname, '') AS name
       FROM withdraw_apply a
       LEFT JOIN users u ON u.id = a.userId${where}
      ORDER BY a.appliedAt DESC, a.id DESC
      LIMIT ? OFFSET ?`,
    [...values, params.pageSize, offset]
  )) as Array<WithdrawApplyRow & { phone: string; name: string }>
  return { list, total: toInt(totalRow?.count) }
}

export async function readWithdrawBatchById(id: string): Promise<WithdrawBatchRow | null> {
  return queryOne<WithdrawBatchRow>('SELECT * FROM withdraw_batch WHERE id = ? LIMIT 1', [id])
}

export async function listWithdrawBatches(params: {
  page: number
  pageSize: number
}): Promise<{ list: WithdrawBatchRow[]; total: number }> {
  const totalRow = await queryOne<{ count: number | string }>(
    'SELECT COUNT(1) AS count FROM withdraw_batch'
  )
  const offset = (params.page - 1) * params.pageSize
  const list = (await query(
    `SELECT * FROM withdraw_batch
      ORDER BY settleDate DESC, id DESC
      LIMIT ? OFFSET ?`,
    [params.pageSize, offset]
  )) as WithdrawBatchRow[]
  return { list, total: toInt(totalRow?.count) }
}

export async function readWithdrawBatchByNo(batchNo: string): Promise<WithdrawBatchRow | null> {
  return queryOne<WithdrawBatchRow>('SELECT * FROM withdraw_batch WHERE batchNo = ? LIMIT 1', [
    batchNo,
  ])
}

export async function insertWithdrawBatchIgnoreTx(
  conn: TxConn,
  input: {
    id: string
    batchNo: string
    settleDate: string
    createdBy: string
  }
): Promise<boolean> {
  const [result] = (await conn.query(
    `INSERT IGNORE INTO withdraw_batch
       (id, batchNo, settleDate, totalCents, userCount, status, createdBy, createdAt)
     VALUES (?, ?, ?, 0, 0, 'created', ?, NOW())`,
    [input.id, input.batchNo, input.settleDate, input.createdBy]
  )) as unknown as [{ affectedRows: number }]
  return Number(result.affectedRows ?? 0) > 0
}

export async function lockWithdrawBatchByNoTx(
  conn: TxConn,
  batchNo: string
): Promise<WithdrawBatchRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM withdraw_batch WHERE batchNo = ? LIMIT 1 FOR UPDATE',
    [batchNo]
  )
  return ((rows as WithdrawBatchRow[])[0] as WithdrawBatchRow | undefined) || null
}

export async function listApprovedUnbatchedAppliesTx(
  conn: TxConn,
  limit: number
): Promise<Array<{ id: string; userId: string; amountCents: number | string }>> {
  const [rows] = await conn.query(
    `SELECT id, userId, amountCents FROM withdraw_apply
      WHERE status = 'approved' AND batchId = ''
      ORDER BY appliedAt ASC, id ASC
      LIMIT ? FOR UPDATE`,
    [limit]
  )
  return rows as Array<{ id: string; userId: string; amountCents: number | string }>
}

export async function attachWithdrawAppliesTx(
  conn: TxConn,
  batchId: string,
  ids: string[]
): Promise<number> {
  if (ids.length === 0) return 0
  const placeholders = ids.map(() => '?').join(',')
  const [result] = await conn.query(
    `UPDATE withdraw_apply
        SET batchId = ?, updatedAt = NOW()
      WHERE id IN (${placeholders}) AND status = 'approved' AND batchId = ''`,
    [batchId, ...ids]
  )
  return Number((result as { affectedRows?: number }).affectedRows ?? 0)
}

export async function refreshWithdrawBatchTotalsTx(
  conn: TxConn,
  batchId: string
): Promise<{ totalCents: number; userCount: number; itemCount: number }> {
  const [rows] = await conn.query(
    `SELECT COALESCE(SUM(amountCents), 0) AS totalCents,
            COUNT(DISTINCT userId) AS userCount,
            COUNT(*) AS itemCount
       FROM withdraw_apply WHERE batchId = ?`,
    [batchId]
  )
  const row = (rows as Array<{
    totalCents?: number | string
    userCount?: number | string
    itemCount?: number | string
  }>)[0]
  const totalCents = toInt(row?.totalCents)
  const userCount = toInt(row?.userCount)
  const itemCount = toInt(row?.itemCount)
  await conn.query(
    `UPDATE withdraw_batch
        SET totalCents = ?, userCount = ?
      WHERE id = ?`,
    [totalCents, userCount, batchId]
  )
  return { totalCents, userCount, itemCount }
}

export async function listWithdrawAppliesByBatch(
  batchId: string
): Promise<Array<WithdrawApplyRow & { phone: string; name: string }>> {
  return (await query(
    `SELECT a.*, COALESCE(u.phone, '') AS phone, COALESCE(u.nickname, '') AS name
       FROM withdraw_apply a
       LEFT JOIN users u ON u.id = a.userId
      WHERE a.batchId = ?
      ORDER BY a.userId ASC, a.id ASC`,
    [batchId]
  )) as Array<WithdrawApplyRow & { phone: string; name: string }>
}

export interface WalletMismatchRow {
  userId: string
  availableCents: number
  pendingCents: number
  frozenCents: number
  withdrawnCents: number
  netCents: number
  orderIds: string[]
}

/**
 * 对账公式：SUM(wallet_record 净额) == available + pending + frozen + withdrawn。
 * 影子流水与已取消流水不参与；钱包缺失但存在实盘流水的用户也要报出。
 */
export async function listWalletMismatches(limit = 200): Promise<WalletMismatchRow[]> {
  const rows = (await query(
    `SELECT t.userId, t.availableCents, t.pendingCents, t.frozenCents, t.withdrawnCents, t.netCents
       FROM (
         SELECT w.userId, w.availableCents, w.pendingCents, w.frozenCents, w.withdrawnCents,
                COALESCE(r.netCents, 0) AS netCents
           FROM user_wallet w
           LEFT JOIN (
             SELECT userId,
                    SUM(CASE WHEN direction = 1 THEN amountCents ELSE -amountCents END) AS netCents
               FROM wallet_record
              WHERE status <> 'canceled' AND isShadow = 0
              GROUP BY userId
           ) r ON r.userId = w.userId
         UNION ALL
         SELECT r.userId, 0, 0, 0, 0, r.netCents
           FROM (
             SELECT userId,
                    SUM(CASE WHEN direction = 1 THEN amountCents ELSE -amountCents END) AS netCents
               FROM wallet_record
              WHERE status <> 'canceled' AND isShadow = 0
              GROUP BY userId
           ) r
           LEFT JOIN user_wallet w ON w.userId = r.userId
          WHERE w.userId IS NULL
       ) t
      WHERE t.netCents <> t.availableCents + t.pendingCents + t.frozenCents + t.withdrawnCents
      LIMIT ?`,
    [limit]
  )) as Array<{
    userId: string
    availableCents: number | string
    pendingCents: number | string
    frozenCents: number | string
    withdrawnCents: number | string
    netCents: number | string
  }>
  const mismatches = rows.map((row) => ({
    userId: row.userId,
    availableCents: toInt(row.availableCents),
    pendingCents: toInt(row.pendingCents),
    frozenCents: toInt(row.frozenCents),
    withdrawnCents: toInt(row.withdrawnCents),
    netCents: toInt(row.netCents),
    orderIds: [] as string[],
  }))
  if (mismatches.length === 0) return mismatches

  const placeholders = mismatches.map(() => '?').join(', ')
  const orderRows = (await query(
    `SELECT userId, orderId, MAX(createdAt) AS lastAt
       FROM wallet_record
      WHERE userId IN (${placeholders})
        AND orderId <> '' AND isShadow = 0 AND status <> 'canceled'
      GROUP BY userId, orderId
      ORDER BY lastAt DESC
      LIMIT 1000`,
    mismatches.map((row) => row.userId)
  )) as Array<{ userId: string; orderId: string }>
  const byUser = new Map<string, string[]>()
  for (const row of orderRows) {
    const list = byUser.get(row.userId) ?? []
    if (list.length < 20) list.push(row.orderId)
    byUser.set(row.userId, list)
  }
  return mismatches.map((row) => ({ ...row, orderIds: byUser.get(row.userId) ?? [] }))
}

export interface ShadowReportRecordRow {
  id: string
  userId: string
  type: string
  amountCents: number
  orderId: string
  inviteeId: string
  calcSnapshot: unknown
  createdAt: string | Date
}

export interface ShadowReportData {
  shadowRecords: ShadowReportRecordRow[]
  liveModeCount: number
  liveModeRecords: ShadowReportRecordRow[]
}

export async function readShadowReportData(params: {
  startDate: string
  endDate: string
  limit: number
}): Promise<ShadowReportData> {
  const range = [`${params.startDate} 00:00:00`, `${params.endDate} 23:59:59`]
  const typeFilter = "type IN ('referral_share', 'invite_node2')"
  const [shadowRows, liveRows, liveCountRows] = await Promise.all([
    query(
      `SELECT id, userId, type, amountCents, orderId, inviteeId, calcSnapshot, createdAt
         FROM wallet_record
        WHERE isShadow = 1 AND ${typeFilter}
          AND createdAt >= ? AND createdAt <= ?
        ORDER BY createdAt ASC, id ASC
        LIMIT ?`,
      [...range, params.limit]
    ),
    query(
      `SELECT id, userId, type, amountCents, orderId, inviteeId, calcSnapshot, createdAt
         FROM wallet_record
        WHERE isShadow = 0 AND ${typeFilter}
          AND createdAt >= ? AND createdAt <= ?
        ORDER BY createdAt ASC, id ASC
        LIMIT 50`,
      range
    ),
    query(
      `SELECT COUNT(*) AS total FROM wallet_record
        WHERE isShadow = 0 AND ${typeFilter}
          AND createdAt >= ? AND createdAt <= ?`,
      range
    ),
  ])
  const toRows = (rows: unknown): ShadowReportRecordRow[] =>
    (rows as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      userId: String(row.userId),
      type: String(row.type),
      amountCents: toInt(row.amountCents),
      orderId: String(row.orderId ?? ''),
      inviteeId: String(row.inviteeId ?? ''),
      calcSnapshot: row.calcSnapshot,
      createdAt: row.createdAt as string | Date,
    }))
  return {
    shadowRecords: toRows(shadowRows),
    liveModeCount: toInt((liveCountRows as Array<{ total?: number | string }>)[0]?.total),
    liveModeRecords: toRows(liveRows),
  }
}

export async function listPendingWalletRecordsTx(
  conn: TxConn,
  settleDate: string,
  limit: number
): Promise<WalletRecordRow[]> {
  const [rows] = await conn.query(
    `SELECT * FROM wallet_record
      WHERE status = 'pending' AND isShadow = 0
        AND (settleDate IS NULL OR settleDate <= ?)
      ORDER BY id ASC
      LIMIT ? FOR UPDATE`,
    [settleDate, limit]
  )
  return rows as WalletRecordRow[]
}

/** 日结前复检订单状态：已驳回订单的待结算流水必须作废而不是入账 */
export async function findRejectedOrderIdsTx(
  conn: TxConn,
  orderIds: string[]
): Promise<Set<string>> {
  if (orderIds.length === 0) return new Set()
  const placeholders = orderIds.map(() => '?').join(',')
  const [rows] = await conn.query(
    `SELECT id FROM orders WHERE status = 'rejected' AND id IN (${placeholders})`,
    orderIds
  )
  return new Set((rows as Array<{ id: string }>).map((row) => row.id))
}

export async function markWalletRecordsAvailableTx(
  conn: TxConn,
  ids: string[]
): Promise<number> {
  if (ids.length === 0) return 0
  const placeholders = ids.map(() => '?').join(',')
  const [result] = await conn.query(
    `UPDATE wallet_record SET status = 'available', updatedAt = NOW()
      WHERE id IN (${placeholders}) AND status = 'pending'`,
    ids
  )
  return Number((result as { affectedRows?: number }).affectedRows ?? 0)
}

export async function markWalletRecordsCanceledTx(
  conn: TxConn,
  ids: string[]
): Promise<number> {
  if (ids.length === 0) return 0
  const placeholders = ids.map(() => '?').join(',')
  const [result] = await conn.query(
    `UPDATE wallet_record SET status = 'canceled', updatedAt = NOW()
      WHERE id IN (${placeholders}) AND status = 'pending'`,
    ids
  )
  return Number((result as { affectedRows?: number }).affectedRows ?? 0)
}