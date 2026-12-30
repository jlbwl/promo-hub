import { createHash } from 'node:crypto'
import { query, queryOne, withTransaction } from '../db.js'
import { formatMySQLDateTime } from './utils.js'
import { likeContains } from '../utils/like.js'
import { toYuan } from '../utils/moneyDualWrite.js'

/**
 * 线下结算记账闭环 · 数据访问层
 *
 * 约定：
 * - 金额一律使用整数分（bigint），数据库返回值可能为字符串，消费方用 Number() 收敛。
 * - 所有会改变状态的写入都带 WHERE status = 期望值，禁止先查后改。
 * - 事务内失败通过 TxAbort 抛出以触发回滚，再在事务外转成可判定的结果。
 */

export type TxConn = Parameters<Parameters<typeof withTransaction>[0]>[0]

export interface SettlementBatchRow {
  id: string
  batchNo: string
  managerId: string
  managerNameSnapshot: string
  status: string
  /** manager_only：经理 → 平台交款；legacy_team_payout：历史批次（经理端只读） */
  settleMode: string
  totalPayableCents: number | string
  itemCount: number | string
  paidItemCount: number | string
  confirmedItemCount: number | string
  fundingAmountCents: number | string | null
  fundingAccount: string
  fundingVoucherNo: string
  fundingRegisteredBy: string
  fundingRegisteredAt: string | null
  fundingConfirmedBy: string | null
  fundingConfirmedAt: string | null
  fundingReviewRemark: string
  idempotencyKey: string
  requestHash: string
  createdBy: string
  createdAt: string
  updatedAt: string
  completedAt: string | null
  /**
   * @deprecated 「接收确认」功能已移除，保留数据库列但不再读写。
   * 撤销锁定改由 fundingRegisteredAt（登记付款）与批次终态（复核通过）表达。
   */
  receivedAt: string | null
  /** @deprecated 同 receivedAt，保留列但不再使用 */
  receivedBy: string
  canceledAt: string | null
  canceledBy: string
  cancelReason: string
  remark: string
  accountingPeriod: string | null
  isBackfill: number | boolean
  confirmedAt: string | null
  approvalStatus: string | null
  approvedBy: string | null
  approvedAt: string | null
}

export interface SettlementItemRow {
  id: string
  batchId: string
  orderId: string
  commissionId: string
  userId: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  productNameSnapshot: string
  grossAmountCents: number | string
  feeCents: number | string
  payableAmountCents: number | string
  paidAmountCents: number | string
  status: string
  paymentMethod: string
  payoutVoucherNo: string
  paidAt: string | null
  paidBy: string
  confirmedAt: string | null
  confirmedBy: string
  failureReason: string
  cancelReason: string
  active: number | null
  createdAt: string
  updatedAt: string
  accountingPeriod: string | null
  adjustedAmountCents: number | string
  isBackfill: number | boolean
}

export interface SettlementVoucherRow {
  id: string
  scope: string
  batchId: string
  itemId: string
  fileUrl: string
  storageKey: string
  fileHash: string
  fileName: string
  mime: string
  size: number | string
  uploadedBy: string
  uploadedAt: string
  reviewStatus: string
  reviewedBy: string
  reviewedAt: string | null
  rejectReason: string
}

export interface SettlementOrderRow {
  id: string
  userId: string | null
  managerId: string | null
  productName: string | null
  optionLabel: string | null
  productPrice: number | string | null
  /** 下单时固化的渠道价（分）：经理→平台结算基数；NULL 表示历史订单（按 productPrice 兜底） */
  channelPriceCents?: number | string | null
  userName: string | null
  userPhone: string | null
  teamName: string | null
  fundAccount: string | null
  status: string
  payoutBatchId: string | null
  reviewedAt: string | null
  createdAt: string
  /** 是否已有预付/尾款结算流水（EXISTS 子查询返回 0/1） */
  hasCommissionSettlement?: number | string | null
}

export interface SettlementCommissionRow {
  id: string
  orderId: string
  status: string
  amount: number | string | null
}

export interface SettlementCandidateRow extends SettlementOrderRow {
  commissionId: string | null
  commissionAmount: number | string | null
  commissionStatus: string | null
  /** 经理端应付金额（分）：驳回单为 0，其余为渠道价（缺渠道价的历史订单回退到推广费） */
  payableAmountCents: number | string
}

function isDuplicateKeyError(error: unknown, indexName?: string): boolean {
  const err = error as { code?: string; errno?: number; message?: string }
  if (err?.code !== 'ER_DUP_ENTRY' && err?.errno !== 1062) return false
  if (!indexName) return true
  return String(err?.message || '').includes(indexName)
}

export class TxAbort extends Error {
  constructor(
    public readonly reason: string,
    public readonly orderId?: string
  ) {
    super(reason)
    this.name = 'TxAbort'
  }
}

async function execUpdate(conn: TxConn, sql: string, params: unknown[]): Promise<number> {
  const [result] = await conn.query(sql, params)
  return Number((result as { affectedRows?: number }).affectedRows || 0)
}

function isDeadlockError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number }
  return err?.code === 'ER_LOCK_DEADLOCK' || err?.errno === 1213
}

/**
 * 按日发号：序列表单行自增。
 *
 * 不再对 settlement_batches 做 `LIKE ... FOR UPDATE`（会形成间隙锁，并发建批互相等待后死锁），
 * 改为只锁 settlement_batch_seq 中当天那一行（PK 等值），发号顺序稳定、锁范围固定。
 * 首次使用某天时用只读快照回填当天最大序号（不加锁），再在事务内自增。
 */
async function nextBatchNo(conn: TxConn): Promise<string> {
  const now = formatMySQLDateTime(new Date()) || ''
  const seqDate = now.slice(0, 10).replace(/-/g, '')
  const prefix = `ST${seqDate}`

  // 只读快照：当天已有批次的最大序号；普通 SELECT 不加锁，避免重新引入范围锁
  const [maxRows] = await conn.query(
    'SELECT COALESCE(MAX(CAST(SUBSTRING(batchNo, 11) AS UNSIGNED)), 0) AS maxSeq FROM settlement_batches WHERE batchNo LIKE ?',
    [`${prefix}%`]
  )
  const initialSeq = Number((maxRows as Array<{ maxSeq?: number | string }>)[0]?.maxSeq) || 0

  // 行不存在时初始化；已存在保持原值（不回退已发出的序号）
  await conn.query(
    'INSERT INTO settlement_batch_seq (seqDate, lastSeq) VALUES (?, ?) ON DUPLICATE KEY UPDATE lastSeq = lastSeq',
    [seqDate, initialSeq]
  )

  // 单行：先锁后取再自增，同一事务内序号唯一且有序
  const [seqRows] = await conn.query(
    'SELECT lastSeq FROM settlement_batch_seq WHERE seqDate = ? FOR UPDATE',
    [seqDate]
  )
  const currentSeq = Number((seqRows as Array<{ lastSeq?: number | string }>)[0]?.lastSeq) || 0
  const nextSeq = currentSeq + 1
  await conn.query(
    'UPDATE settlement_batch_seq SET lastSeq = ?, updatedAt = NOW() WHERE seqDate = ?',
    [nextSeq, seqDate]
  )

  return `${prefix}${String(nextSeq).padStart(6, '0')}`
}

async function readBatchForUpdate(conn: TxConn, batchId: string): Promise<SettlementBatchRow | null> {
  const [rows] = await conn.query('SELECT * FROM settlement_batches WHERE id = ? FOR UPDATE', [batchId])
  return ((rows as SettlementBatchRow[])[0] as SettlementBatchRow | undefined) || null
}

async function readItemForUpdate(conn: TxConn, itemId: string): Promise<SettlementItemRow | null> {
  const [rows] = await conn.query('SELECT * FROM settlement_items WHERE id = ? FOR UPDATE', [itemId])
  return ((rows as SettlementItemRow[])[0] as SettlementItemRow | undefined) || null
}

interface BatchCounters {
  itemCount: number
  paidItemCount: number
  confirmedItemCount: number
  unsettledCount: number
}

/** 按明细实际状态回填批次计数（避免并发下计数器漂移） */
async function refreshBatchCounters(conn: TxConn, batchId: string): Promise<BatchCounters> {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS itemCount,
            SUM(CASE WHEN status IN ('paid','confirmed') THEN 1 ELSE 0 END) AS paidItemCount,
            SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmedItemCount,
            SUM(CASE WHEN status IN ('pending','paid') THEN 1 ELSE 0 END) AS unsettledCount
     FROM settlement_items WHERE batchId = ?`,
    [batchId]
  )
  const row = (rows as Array<Record<string, unknown>>)[0] || {}
  const counters: BatchCounters = {
    itemCount: Number(row.itemCount) || 0,
    paidItemCount: Number(row.paidItemCount) || 0,
    confirmedItemCount: Number(row.confirmedItemCount) || 0,
    unsettledCount: Number(row.unsettledCount) || 0,
  }
  await conn.query(
    'UPDATE settlement_batches SET itemCount = ?, paidItemCount = ?, confirmedItemCount = ?, updatedAt = NOW() WHERE id = ?',
    [counters.itemCount, counters.paidItemCount, counters.confirmedItemCount, batchId]
  )
  return counters
}

// ============================================
// 查询
// ============================================

export async function readSettlementBatch(id: string): Promise<SettlementBatchRow | null> {
  return queryOne<SettlementBatchRow>('SELECT * FROM settlement_batches WHERE id = ?', [id])
}

export async function readSettlementBatchByIdempotencyKey(
  key: string
): Promise<SettlementBatchRow | null> {
  return queryOne<SettlementBatchRow>(
    'SELECT * FROM settlement_batches WHERE idempotencyKey = ? LIMIT 1',
    [key]
  )
}

export async function readSettlementItemsByBatch(batchId: string): Promise<SettlementItemRow[]> {
  return (await query(
    'SELECT * FROM settlement_items WHERE batchId = ? ORDER BY createdAt ASC, id ASC',
    [batchId]
  )) as SettlementItemRow[]
}

export async function readSettlementItem(id: string): Promise<SettlementItemRow | null> {
  return queryOne<SettlementItemRow>('SELECT * FROM settlement_items WHERE id = ?', [id])
}

export async function readSettlementVouchersByBatch(batchId: string): Promise<SettlementVoucherRow[]> {
  return (await query(
    'SELECT * FROM settlement_vouchers WHERE batchId = ? ORDER BY uploadedAt ASC, id ASC',
    [batchId]
  )) as SettlementVoucherRow[]
}

export async function readSettlementVoucher(id: string): Promise<SettlementVoucherRow | null> {
  return queryOne<SettlementVoucherRow>('SELECT * FROM settlement_vouchers WHERE id = ?', [id])
}

export async function readSettlementVoucherByHash(
  scope: string,
  batchId: string,
  itemId: string,
  fileHash: string
): Promise<SettlementVoucherRow | null> {
  return queryOne<SettlementVoucherRow>(
    `SELECT * FROM settlement_vouchers
     WHERE scope = ? AND batchId = ? AND itemId = ? AND fileHash = ? LIMIT 1`,
    [scope, batchId, itemId, fileHash]
  )
}

export async function readOrdersForSettlement(ids: string[]): Promise<SettlementOrderRow[]> {
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(', ')
  return (await query(
    `SELECT id, userId, managerId, productName, optionLabel, productPrice, channelPriceCents,
            userName, userPhone,
            teamName, fundAccount, status, payoutBatchId, reviewedAt, createdAt,
            EXISTS (SELECT 1 FROM commission_settlements cs WHERE cs.orderId = orders.id) AS hasCommissionSettlement
     FROM orders WHERE id IN (${placeholders}) AND deleted = 0`,
    ids
  )) as SettlementOrderRow[]
}

export async function readCommissionsByOrderIds(
  orderIds: string[]
): Promise<SettlementCommissionRow[]> {
  if (orderIds.length === 0) return []
  const placeholders = orderIds.map(() => '?').join(', ')
  return (await query(
    `SELECT id, orderId, status, amount FROM commissions WHERE orderId IN (${placeholders})`,
    orderIds
  )) as SettlementCommissionRow[]
}

export interface SettlementCandidateParams {
  managerId?: string
  keyword?: string
  page?: number
  pageSize?: number
}

export async function readSettlementCandidates(
  params: SettlementCandidateParams
): Promise<{ list: SettlementCandidateRow[]; total: number }> {
  // 经理审核过的订单全部可入批：已通过 / 待发放 / 已结算 / 已驳回；
  // 经理结算独立于团队结算，不检查 commission_settlements 流水：
  // 同一订单先后走经理渠道结算与平台团队结算属于正常业务，不在此排除。
  const where: string[] = [
    'o.deleted = 0',
    "o.status IN ('approved', 'pending_payment', 'settled', 'rejected')",
    "(o.payoutBatchId IS NULL OR o.payoutBatchId = '')",
  ]
  const values: unknown[] = []
  if (params.managerId) {
    where.push('o.managerId = ?')
    values.push(params.managerId)
  }
  if (params.keyword) {
    where.push("(o.productName LIKE ? ESCAPE '!' OR o.userName LIKE ? ESCAPE '!' OR o.userPhone LIKE ? ESCAPE '!' OR o.id LIKE ? ESCAPE '!')")
    const like = likeContains(params.keyword)
    values.push(like, like, like, like)
  }
  const whereClause = where.join(' AND ')
  const page = Math.max(1, params.page || 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 50))

  const countRow = await queryOne<{ total?: number | string }>(
    `SELECT COUNT(1) AS total FROM orders o WHERE ${whereClause}`,
    values
  )
  const total = Number(countRow?.total) || 0
  if (total === 0) return { list: [], total }

  const list = (await query(
    `SELECT o.id, o.userId, o.managerId, o.productName, o.optionLabel, o.productPrice, o.channelPriceCents,
            o.userName, o.userPhone, o.teamName, o.fundAccount, o.status, o.payoutBatchId,
            o.reviewedAt, o.createdAt,
            CASE WHEN o.status = 'rejected' THEN 0
                 ELSE COALESCE(o.channelPriceCents, ROUND(COALESCE(o.productPrice, 0) * 100)) END AS payableAmountCents,
            c.id AS commissionId, c.amount AS commissionAmount, c.status AS commissionStatus
     FROM orders o
     LEFT JOIN commissions c ON c.orderId = o.id
     WHERE ${whereClause}
     ORDER BY o.reviewedAt DESC, o.createdAt DESC
     LIMIT ? OFFSET ?`,
    [...values, pageSize, (page - 1) * pageSize]
  )) as SettlementCandidateRow[]

  return { list, total }
}

export interface SettlementBatchListParams {
  managerId?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page?: number
  pageSize?: number
}

export async function listSettlementBatches(
  params: SettlementBatchListParams
): Promise<{ list: SettlementBatchRow[]; total: number }> {
  const where: string[] = ['1 = 1']
  const values: unknown[] = []
  if (params.managerId) {
    where.push('managerId = ?')
    values.push(params.managerId)
  }
  if (params.status) {
    const statuses = params.status.split(',').map((s) => s.trim()).filter(Boolean)
    if (statuses.length > 0) {
      where.push(`status IN (${statuses.map(() => '?').join(', ')})`)
      values.push(...statuses)
    }
  }
  if (params.keyword) {
    where.push("(batchNo LIKE ? ESCAPE '!' OR managerNameSnapshot LIKE ? ESCAPE '!')")
    const like = likeContains(params.keyword)
    values.push(like, like)
  }
  if (params.startDate) {
    where.push('createdAt >= ?')
    values.push(`${params.startDate} 00:00:00`)
  }
  if (params.endDate) {
    where.push('createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.endDate} 00:00:00`)
  }
  const whereClause = where.join(' AND ')
  const page = Math.max(1, params.page || 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 20))

  const countRow = await queryOne<{ total?: number | string }>(
    `SELECT COUNT(1) AS total FROM settlement_batches WHERE ${whereClause}`,
    values
  )
  const total = Number(countRow?.total) || 0
  if (total === 0) return { list: [], total }

  const list = (await query(
    `SELECT * FROM settlement_batches WHERE ${whereClause}
     ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
    [...values, pageSize, (page - 1) * pageSize]
  )) as SettlementBatchRow[]
  return { list, total }
}

export interface CommissionPaidBatchListParams {
  managerId?: string
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page?: number
  pageSize?: number
}

export interface CommissionPaidBatchRow {
  payDate: string
  settleStage: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  itemCount: number | string
  amountCents: number | string
  paidAt: string
  operatorNames: string
}

export interface CommissionPaidBatchItemRow {
  settlementId: string
  orderId: string
  settleStage: string
  amountCents: number | string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  productNameSnapshot: string
  managerNameSnapshot: string
  teamName: string
  operatorName: string
  operatorRole: string
  remark: string
  paidAt: string
}

/**
 * 平台应付（预付/尾款已打款）实时聚合。
 *
 * 只读取 commission_settlements + commission_settlement_operations，
 * 以每笔结算单最后一笔动作为准：最后一笔必须是 mark_paid，后续被冲正/抵扣的不计入。
 * 不写 settlement_batches，避免与旧批次的唯一约束和状态机冲突。
 */
function buildCommissionPaidWhere(params: CommissionPaidBatchListParams): {
  whereClause: string
  values: unknown[]
} {
  const where: string[] = [
    // 统一口径：只读 paidAt（非空 ⇔ 最后一笔核销动作是 mark_paid）
    'cs.paidAt IS NOT NULL',
    "op.action = 'mark_paid'",
    "cs.settleStage IN ('prepay', 'tail')",
    `NOT EXISTS (
      SELECT 1 FROM commission_settlement_operations x
      WHERE x.settlementId = op.settlementId
        AND x.id <> op.id
        AND (x.createdAt > op.createdAt OR (x.createdAt = op.createdAt AND x.id > op.id))
    )`,
  ]
  const values: unknown[] = []
  if (params.stage) {
    where.push('cs.settleStage = ?')
    values.push(params.stage)
  }
  if (params.managerId) {
    where.push("COALESCE(o.managerId, '') = ?")
    values.push(params.managerId)
  }
  if (params.startDate) {
    where.push('cs.paidAt >= ?')
    values.push(`${params.startDate} 00:00:00`)
  }
  if (params.endDate) {
    where.push('cs.paidAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.endDate} 00:00:00`)
  }
  return { whereClause: where.join(' AND '), values }
}

const COMMISSION_PAID_FROM = `
  FROM commission_settlement_operations op
  JOIN commission_settlements cs ON cs.id = op.settlementId
  JOIN orders o ON o.id = cs.orderId
  LEFT JOIN managers m ON m.id = o.managerId`

export async function listCommissionPaidBatches(
  params: CommissionPaidBatchListParams
): Promise<{ list: CommissionPaidBatchRow[]; total: number }> {
  const { whereClause, values } = buildCommissionPaidWhere(params)
  const groupBy = `GROUP BY DATE_FORMAT(cs.paidAt, '%Y-%m-%d'), cs.settleStage, o.managerId, o.teamName`
  const havingValues: unknown[] = []
  let having = ''
  if (params.keyword) {
    having = `
      HAVING (
        managerNameSnapshot LIKE ? ESCAPE '!'
        OR teamName LIKE ? ESCAPE '!'
      )`
    const like = likeContains(params.keyword)
    havingValues.push(like, like)
  }
  const page = Math.max(1, params.page || 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 20))

  const countRow = await queryOne<{ total?: number | string }>(
    `SELECT COUNT(1) AS total FROM (
       SELECT 1,
         MAX(COALESCE(m.name, m.teamName, o.managerId, '')) AS managerNameSnapshot,
         COALESCE(o.teamName, '') AS teamName
       ${COMMISSION_PAID_FROM}
       WHERE ${whereClause}
       ${groupBy}
       ${having}
     ) t`,
    [...values, ...havingValues]
  )
  const total = Number(countRow?.total) || 0
  if (total === 0) return { list: [], total }

  const list = (await query(
    `SELECT
       DATE_FORMAT(cs.paidAt, '%Y-%m-%d') AS payDate,
       cs.settleStage AS settleStage,
       COALESCE(o.managerId, '') AS managerId,
       MAX(COALESCE(m.name, m.teamName, o.managerId, '')) AS managerNameSnapshot,
       COALESCE(o.teamName, '') AS teamName,
       COUNT(DISTINCT cs.id) AS itemCount,
       SUM(CAST(cs.amountCents AS SIGNED)) AS amountCents,
       MAX(cs.paidAt) AS paidAt,
       GROUP_CONCAT(DISTINCT op.operatorName) AS operatorNames
     ${COMMISSION_PAID_FROM}
     WHERE ${whereClause}
     ${groupBy}
     ${having}
     ORDER BY MAX(cs.paidAt) DESC
     LIMIT ? OFFSET ?`,
    [...values, ...havingValues, pageSize, (page - 1) * pageSize]
  )) as CommissionPaidBatchRow[]
  return { list, total }
}

export interface CommissionPaidBatchItemParams {
  payDate: string
  settleStage: string
  managerId: string
  teamName: string
}

export async function listCommissionPaidBatchItems(
  params: CommissionPaidBatchItemParams
): Promise<CommissionPaidBatchItemRow[]> {
  return (await query(
    `SELECT
       cs.id AS settlementId,
       cs.orderId AS orderId,
       cs.settleStage AS settleStage,
       CAST(cs.amountCents AS SIGNED) AS amountCents,
       cs.payeeNameSnapshot AS payeeNameSnapshot,
       cs.payeePhoneSnapshot AS payeePhoneSnapshot,
       cs.productNameSnapshot AS productNameSnapshot,
       COALESCE(m.name, m.teamName, o.managerId, '') AS managerNameSnapshot,
       COALESCE(o.teamName, '') AS teamName,
       op.operatorName AS operatorName,
       op.operatorRole AS operatorRole,
       op.remark AS remark,
       cs.paidAt AS paidAt
     ${COMMISSION_PAID_FROM}
     WHERE cs.paidAt IS NOT NULL
       AND op.action = 'mark_paid'
       AND cs.settleStage IN ('prepay', 'tail')
       AND cs.settleStage = ?
       AND DATE(cs.paidAt) = ?
       AND COALESCE(o.managerId, '') = ?
       AND COALESCE(o.teamName, '') = ?
       AND NOT EXISTS (
         SELECT 1 FROM commission_settlement_operations x
         WHERE x.settlementId = op.settlementId
           AND x.id <> op.id
           AND (x.createdAt > op.createdAt OR (x.createdAt = op.createdAt AND x.id > op.id))
       )
     ORDER BY op.createdAt ASC, cs.id ASC`,
    [params.settleStage, params.payDate, params.managerId, params.teamName]
  )) as CommissionPaidBatchItemRow[]
}

/** 虚拟批次 ID：来源+日期+经理+团队，仅用于前端行 key/详情定位 */
export function commissionPaidBatchId(row: {
  payDate: string
  settleStage: string
  managerId: string
  teamName: string
}): string {
  const team = createHash('sha1').update(row.teamName).digest('hex').slice(0, 8)
  return `cpb_${row.settleStage}_${row.payDate.replace(/-/g, '')}_${row.managerId || 'none'}_${team}`
}

export interface SettlementItemListParams {
  batchId?: string
  managerId?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page?: number
  pageSize?: number
  forExport?: boolean
}

export async function listSettlementItems(
  params: SettlementItemListParams
): Promise<{ list: Array<SettlementItemRow & { batchNo: string; managerId: string }>; total: number }> {
  const where: string[] = ['1 = 1']
  const values: unknown[] = []
  if (params.batchId) {
    where.push('i.batchId = ?')
    values.push(params.batchId)
  }
  if (params.managerId) {
    where.push('b.managerId = ?')
    values.push(params.managerId)
  }
  if (params.status) {
    const statuses = params.status.split(',').map((s) => s.trim()).filter(Boolean)
    if (statuses.length > 0) {
      where.push(`i.status IN (${statuses.map(() => '?').join(', ')})`)
      values.push(...statuses)
    }
  }
  if (params.keyword) {
    where.push("(b.batchNo LIKE ? ESCAPE '!' OR i.orderId LIKE ? ESCAPE '!' OR i.payeeNameSnapshot LIKE ? ESCAPE '!')")
    const like = likeContains(params.keyword)
    values.push(like, like, like)
  }
  if (params.startDate) {
    where.push('i.createdAt >= ?')
    values.push(`${params.startDate} 00:00:00`)
  }
  if (params.endDate) {
    where.push('i.createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.endDate} 00:00:00`)
  }
  const whereClause = where.join(' AND ')
  const page = Math.max(1, params.page || 1)
  const pageSize = params.forExport ? 5000 : Math.min(100, Math.max(1, params.pageSize || 20))

  const countRow = await queryOne<{ total?: number | string }>(
    `SELECT COUNT(1) AS total FROM settlement_items i
     JOIN settlement_batches b ON b.id = i.batchId WHERE ${whereClause}`,
    values
  )
  const total = Number(countRow?.total) || 0
  if (total === 0) return { list: [], total }

  const list = (await query(
    `SELECT i.*, b.batchNo AS batchNo, b.managerId AS managerId
     FROM settlement_items i
     JOIN settlement_batches b ON b.id = i.batchId
     WHERE ${whereClause}
     ORDER BY i.createdAt DESC LIMIT ? OFFSET ?`,
    [...values, pageSize, (page - 1) * pageSize]
  )) as Array<SettlementItemRow & { batchNo: string; managerId: string }>
  return { list, total }
}

// ============================================
// 写入
// ============================================

export interface CreateBatchInput {
  id: string
  managerId: string
  managerNameSnapshot: string
  settleMode: 'manager_only' | 'legacy_team_payout'
  totalPayableCents: number
  itemCount: number
  idempotencyKey: string
  requestHash: string
  createdBy: string
  remark: string
  items: Array<{
    id: string
    orderId: string
    commissionId: string
    userId: string
    payeeNameSnapshot: string
    payeePhoneSnapshot: string
    payeeAccountSnapshot: string
    productNameSnapshot: string
    grossAmountCents: number
    feeCents: number
    payableAmountCents: number
  }>
}

export type CreateBatchTxResult =
  | { ok: true; batchNo: string }
  | {
      ok: false
      reason:
        | 'IDEMPOTENCY_CONFLICT'
        | 'BATCH_NO_CONFLICT'
        | 'BATCH_RETRY_EXHAUSTED'
        | 'ORDER_STATE_CONFLICT'
        | 'ORDER_ALREADY_IN_BATCH'
      orderId?: string
    }

/**
 * 创建批次（事务）：
 * 1. 批次号按当天序列生成（唯一索引兜底）
 * 2. 订单只写 payoutBatchId（不改订单状态，便于已结算/驳回订单入批）
 * 3. 写明细快照；唯一索引 (orderId, active) 兜底并发重复入批
 * 4. 总额为 0 时批次直接进入终态 no_payment，不留在待付款
 *
 * 事务本体；死锁重试由外层 createSettlementBatchTx 负责，
 * 每次重试都会重新开启事务，失败事务的写入已回滚。
 */
async function createSettlementBatchTxOnce(input: CreateBatchInput): Promise<CreateBatchTxResult> {
  const now = formatMySQLDateTime(new Date()) || ''
  // 全 0 批次（全部为驳回单）没有交款动作，创建即终态
  const batchStatus = input.totalPayableCents > 0 ? 'pending_funding' : 'no_payment'
  const completedAt = input.totalPayableCents > 0 ? null : now
  try {
    const batchNo = await withTransaction(async (conn) => {
      const no = await nextBatchNo(conn)
      try {
        await conn.query(
          `INSERT INTO settlement_batches
            (id, batchNo, managerId, managerNameSnapshot, status, settleMode, totalPayableCents, totalPayable, itemCount,
             idempotencyKey, requestHash, createdBy, remark, createdAt, updatedAt, completedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.id,
            no,
            input.managerId,
            input.managerNameSnapshot,
            batchStatus,
            input.settleMode,
            input.totalPayableCents,
            toYuan(input.totalPayableCents),
            input.itemCount,
            input.idempotencyKey,
            input.requestHash,
            input.createdBy,
            input.remark,
            now,
            now,
            completedAt,
          ]
        )
      } catch (error) {
        if (isDuplicateKeyError(error, 'uniq_settlement_batches_idempotency')) {
          throw new TxAbort('IDEMPOTENCY_CONFLICT')
        }
        if (isDuplicateKeyError(error, 'uniq_settlement_batches_batch_no')) {
          throw new TxAbort('BATCH_NO_CONFLICT')
        }
        throw error
      }

      for (const item of input.items) {
        // 锁定订单行，保证并发下同一订单只会进入一个批次
        await conn.query('SELECT id FROM orders WHERE id = ? FOR UPDATE', [item.orderId])

        const affected = await execUpdate(
          conn,
          `UPDATE orders
           SET payoutBatchId = ?, updatedAt = NOW()
           WHERE id = ? AND status IN ('approved', 'pending_payment', 'settled', 'rejected')
             AND (payoutBatchId IS NULL OR payoutBatchId = '')`,
          [input.id, item.orderId]
        )
        if (affected === 0) {
          throw new TxAbort('ORDER_STATE_CONFLICT', item.orderId)
        }

        // 应付 > 0 计入本批应付；0 元明细（驳回单）标记无需付款，均为终态
        const itemStatus = item.payableAmountCents > 0 ? 'included' : 'zero_due'
        try {
          await conn.query(
            `INSERT INTO settlement_items
              (id, batchId, orderId, commissionId, userId, payeeNameSnapshot, payeePhoneSnapshot,
               payeeAccountSnapshot, productNameSnapshot, grossAmountCents, grossAmount, feeCents, fee,
               payableAmountCents, payableAmount, paidAmountCents, paidAmount, status, active, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 1, ?, ?)`,
            [
              item.id,
              input.id,
              item.orderId,
              item.commissionId,
              item.userId,
              item.payeeNameSnapshot,
              item.payeePhoneSnapshot,
              item.payeeAccountSnapshot,
              item.productNameSnapshot,
              item.grossAmountCents,
              toYuan(item.grossAmountCents),
              item.feeCents,
              toYuan(item.feeCents),
              item.payableAmountCents,
              toYuan(item.payableAmountCents),
              itemStatus,
              now,
              now,
            ]
          )
        } catch (error) {
          if (isDuplicateKeyError(error, 'uniq_settlement_items_order_active')) {
            throw new TxAbort('ORDER_ALREADY_IN_BATCH', item.orderId)
          }
          if (isDuplicateKeyError(error, 'uniq_settlement_items_batch_order')) {
            throw new TxAbort('ORDER_ALREADY_IN_BATCH', item.orderId)
          }
          throw error
        }
      }
      return no
    })
    return { ok: true, batchNo }
  } catch (error) {
    if (error instanceof TxAbort) {
      return {
        ok: false,
        reason: error.reason as
          | 'IDEMPOTENCY_CONFLICT'
          | 'BATCH_NO_CONFLICT'
          | 'BATCH_RETRY_EXHAUSTED'
          | 'ORDER_STATE_CONFLICT'
          | 'ORDER_ALREADY_IN_BATCH',
        orderId: error.orderId,
      }
    }
    throw error
  }
}

/**
 * 创建批次（含死锁重试）。
 *
 * 发号已改为序列表单行锁，正常情况下不应再出现 ER_LOCK_DEADLOCK；
 * 仍保留一次重试兜底（例如订单行锁与发号行的交叉等待），
 * 两次都失败时返回可映射为 409 的结果，不让 500 冒泡到客户端。
 */
export async function createSettlementBatchTx(input: CreateBatchInput): Promise<CreateBatchTxResult> {
  try {
    return await createSettlementBatchTxOnce(input)
  } catch (error) {
    if (!isDeadlockError(error)) throw error
    try {
      return await createSettlementBatchTxOnce(input)
    } catch (retryError) {
      if (isDeadlockError(retryError)) {
        return { ok: false, reason: 'BATCH_RETRY_EXHAUSTED' }
      }
      throw retryError
    }
  }
}

export interface RegisterFundingInput {
  amountCents: number
  fundingAccount: string
  fundingVoucherNo: string
  operatorId: string
  fundingRegisteredAt: string
}

/** 登记「已付平台」：仅 pending_funding 可写，状态条件更新防重复提交 */
export async function registerSettlementFunding(
  batchId: string,
  input: RegisterFundingInput
): Promise<boolean> {
  const result = (await query(
    `UPDATE settlement_batches
     SET fundingAmountCents = ?, fundingAmount = ?, fundingAccount = ?, fundingVoucherNo = ?,
         fundingRegisteredBy = ?, fundingRegisteredAt = ?,
         fundingReviewRemark = '', status = 'funded_pending_review', updatedAt = NOW()
     WHERE id = ? AND status = 'pending_funding'`,
    [
      input.amountCents,
      toYuan(input.amountCents),
      input.fundingAccount,
      input.fundingVoucherNo,
      input.operatorId,
      input.fundingRegisteredAt,
      batchId,
    ]
  )) as { affectedRows?: number }
  return Number(result?.affectedRows || 0) > 0
}

export type ReviewFundingResult = 'ok' | 'STATUS_CONFLICT'

/**
 * 批次完成时按明细推进订单与佣金（事务内调用，调用方已锁批次行）。
 *
 * 口径：不要求订单处于 pending_payment，而是看订单当前实际状态与批次归属：
 * - 订单 approved / pending_payment → settled，settledAt 取批次完成时间（已有则保留）；
 * - 已结算订单不改状态与发放时间，仅补齐佣金；
 * - 佣金未发放 → paid，paidAt 取批次完成时间（已有则保留）；
 * - 已驳回 / 已删除 / 已合并 / payoutBatchId 不是本批次 / 明细已作废的订单一律不动。
 */
async function settleBatchOrdersTx(conn: TxConn, batchId: string, now: string): Promise<void> {
  await conn.query(
    `UPDATE orders o
     INNER JOIN settlement_items i ON i.orderId = o.id AND i.batchId = ? AND i.active = 1
     SET o.status = 'settled', o.settledAt = COALESCE(o.settledAt, ?), o.updatedAt = NOW()
     WHERE o.deleted = 0 AND o.payoutBatchId = ?
       AND o.status IN ('approved', 'pending_payment')`,
    [batchId, now, batchId]
  )
  // 佣金只回写「订单确实已发放」的明细，避免驳回单 / 未完成的订单被误标已发放
  await conn.query(
    `UPDATE commissions c
     INNER JOIN settlement_items i ON i.orderId = c.orderId AND i.batchId = ? AND i.active = 1
     INNER JOIN orders o ON o.id = i.orderId
     SET c.status = 'paid', c.paidAt = COALESCE(c.paidAt, ?)
     WHERE c.status <> 'paid' AND o.deleted = 0
       AND o.payoutBatchId = ? AND o.status = 'settled'`,
    [batchId, now, batchId]
  )
}

/**
 * 平台复核收款：approve → funded；reject → 退回 pending_funding。
 * 经理结算（manager_only）没有后续打款步骤，复核通过直接进入 completed。
 * 同步更新批次级凭证复核状态。
 */
export async function reviewSettlementFunding(
  batchId: string,
  action: 'approve' | 'reject',
  operatorId: string,
  remark: string
): Promise<ReviewFundingResult> {
  const now = formatMySQLDateTime(new Date()) || ''
  try {
    await withTransaction(async (conn) => {
      const batch = await readBatchForUpdate(conn, batchId)
      if (!batch || batch.status !== 'funded_pending_review') throw new TxAbort('STATUS_CONFLICT')

      const approvedStatus = batch.settleMode === 'manager_only' ? 'completed' : 'funded'
      const nextStatus = action === 'approve' ? approvedStatus : 'pending_funding'
      const completedAt = action === 'approve' && approvedStatus === 'completed' ? now : null

      const affected = await execUpdate(
        conn,
        `UPDATE settlement_batches
         SET status = ?, fundingConfirmedBy = ?, fundingConfirmedAt = ?,
             fundingReviewRemark = ?, completedAt = ?, updatedAt = NOW()
         WHERE id = ? AND status = 'funded_pending_review'`,
        [
          nextStatus,
          action === 'approve' ? operatorId : null,
          action === 'approve' ? now : null,
          remark,
          completedAt,
          batchId,
        ]
      )
      if (affected === 0) throw new TxAbort('STATUS_CONFLICT')

      // 经理批次复核通过即「完成发放」：按批次明细把订单推进为已发放、佣金同步为已发放。
      // 只推进仍处于可结算状态的订单，已结算订单保留原发放时间；
      // 已驳回 / 已删除 / 已合并 / 已不在本批次的订单一律不改。
      if (action === 'approve' && approvedStatus === 'completed') {
        await settleBatchOrdersTx(conn, batchId, now)
      }

      await conn.query(
        `UPDATE settlement_vouchers
         SET reviewStatus = ?, reviewedBy = ?, reviewedAt = ?, rejectReason = ?
         WHERE batchId = ? AND scope = 'batch_funding' AND reviewStatus = 'pending'`,
        [action === 'approve' ? 'approved' : 'rejected', operatorId, now, action === 'reject' ? remark : '', batchId]
      )
    })
    return 'ok'
  } catch (error) {
    if (error instanceof TxAbort) return error.reason as ReviewFundingResult
    throw error
  }
}

export type CancelBatchResult =
  | 'ok'
  | 'NOT_FOUND'
  | 'STATUS_CONFLICT'
  | 'FUNDING_REGISTERED'
  | 'HAS_PAID_ITEMS'
  | 'HAS_CONFIRMED_ITEMS'
  | 'HAS_TEAM_SETTLEMENT'

export interface CancelBatchInput {
  operatorId: string
  reason: string
}

/**
 * 经理撤销批次（事务）。
 *
 * 释放口径：
 * 1. 仅把 payoutBatchId = 本批次的订单置 NULL；
 * 2. 明细不删除，status=canceled、active=NULL，释放 (orderId, active) 唯一槽位；
 * 3. 任一订单已有 commission_settlements（团队结算预付/尾款）直接拒绝，
 *    避免撤销后团队结算失去批次入口；
 * 4. 已登记付款、非 pending_funding（含复核通过后的终态）一律拒绝；
 * 5. receivedAt/receivedBy 已废弃，不再参与锁定判断。
 */
export async function cancelSettlementBatch(
  batchId: string,
  input: CancelBatchInput
): Promise<CancelBatchResult> {
  const now = formatMySQLDateTime(new Date()) || ''
  try {
    await withTransaction(async (conn) => {
      const batch = await readBatchForUpdate(conn, batchId)
      if (!batch) throw new TxAbort('NOT_FOUND')
      if (batch.status !== 'pending_funding') throw new TxAbort('STATUS_CONFLICT')
      if (
        batch.fundingRegisteredAt ||
        (batch.fundingAmountCents !== null && batch.fundingAmountCents !== undefined)
      ) {
        throw new TxAbort('FUNDING_REGISTERED')
      }

      const [itemRows] = await conn.query(
        'SELECT status, paidAmountCents FROM settlement_items WHERE batchId = ? FOR UPDATE',
        [batchId]
      )
      const items = itemRows as Array<{ status: string; paidAmountCents: number | string }>
      if (items.some((item) => item.status === 'confirmed')) {
        throw new TxAbort('HAS_CONFIRMED_ITEMS')
      }
      if (items.some((item) => item.status === 'paid' || Number(item.paidAmountCents) > 0)) {
        throw new TxAbort('HAS_PAID_ITEMS')
      }

      const [refRows] = await conn.query(
        `SELECT i.orderId FROM settlement_items i
         JOIN commission_settlements cs ON cs.orderId = i.orderId
         WHERE i.batchId = ? LIMIT 1`,
        [batchId]
      )
      if ((refRows as unknown[]).length > 0) throw new TxAbort('HAS_TEAM_SETTLEMENT')

      await conn.query(
        'UPDATE orders SET payoutBatchId = NULL, updatedAt = NOW() WHERE payoutBatchId = ?',
        [batchId]
      )
      await conn.query(
        `UPDATE settlement_items
         SET status = 'canceled', active = NULL, cancelReason = ?, updatedAt = NOW()
         WHERE batchId = ?`,
        [input.reason, batchId]
      )

      const affected = await execUpdate(
        conn,
        `UPDATE settlement_batches
         SET status = 'canceled', canceledAt = ?, canceledBy = ?, cancelReason = ?, updatedAt = NOW()
         WHERE id = ? AND status = 'pending_funding'`,
        [now, input.operatorId, input.reason, batchId]
      )
      if (affected === 0) throw new TxAbort('STATUS_CONFLICT')
    })
    return 'ok'
  } catch (error) {
    if (error instanceof TxAbort) return error.reason as CancelBatchResult
    throw error
  }
}

export interface ApplyItemPaymentInput {
  itemId: string
  amountCents: number
  paymentMethod: string
  payoutVoucherNo: string
  paidAt: string
  paidBy: string
}

export type ApplyItemPaymentResult =
  | { ok: true; item: SettlementItemRow }
  | {
      ok: false
      reason: 'NOT_FOUND' | 'STATUS_CONFLICT' | 'BATCH_NOT_FUNDED' | 'OVERPAY'
      item?: SettlementItemRow
    }

/**
 * 登记「平台 → 推广者」打款（支持部分打款）：
 * 金额累计写入 paidAmountCents，累计到应付金额时明细转 paid。
 * UPDATE 带累计上限条件，超额/并发重复提交不会写入。
 */
export async function applySettlementItemPayment(
  input: ApplyItemPaymentInput
): Promise<ApplyItemPaymentResult> {
  try {
    const item = await withTransaction(async (conn) => {
      const current = await readItemForUpdate(conn, input.itemId)
      if (!current || current.active === null) throw new TxAbort('NOT_FOUND')
      if (!['pending', 'failed'].includes(current.status)) throw new TxAbort('STATUS_CONFLICT', current.id)

      const batch = await readBatchForUpdate(conn, current.batchId)
      if (!batch) throw new TxAbort('NOT_FOUND')
      if (!['funded', 'paying', 'partial'].includes(batch.status)) {
        throw new TxAbort('BATCH_NOT_FUNDED')
      }

      const payable = Number(current.payableAmountCents) || 0
      const paid = Number(current.paidAmountCents) || 0
      const nextPaid = paid + input.amountCents
      if (nextPaid > payable) throw new TxAbort('OVERPAY', current.id)

      const nextStatus = nextPaid >= payable ? 'paid' : 'pending'
      const affected = await execUpdate(
        conn,
        `UPDATE settlement_items
         SET paidAmountCents = paidAmountCents + ?, paidAmount = (COALESCE(paidAmountCents, 0) + ?) / 100,
             status = ?, paymentMethod = ?,
             payoutVoucherNo = ?, paidAt = ?, paidBy = ?, failureReason = '', updatedAt = NOW()
         WHERE id = ? AND status IN ('pending','failed')`,
        [
          input.amountCents,
          input.amountCents,
          nextStatus,
          input.paymentMethod,
          input.payoutVoucherNo,
          input.paidAt,
          input.paidBy,
          input.itemId,
        ]
      )
      if (affected === 0) throw new TxAbort('STATUS_CONFLICT', current.id)

      if (nextStatus === 'paid') {
        await conn.query(
          `UPDATE settlement_vouchers
           SET reviewStatus = 'approved', reviewedBy = ?, reviewedAt = NOW()
           WHERE batchId = ? AND itemId = ? AND scope = 'item_payout' AND reviewStatus = 'pending'`,
          [input.paidBy, current.batchId, current.id]
        )
      }

      await conn.query(
        `UPDATE settlement_batches SET status = 'paying', updatedAt = NOW()
         WHERE id = ? AND status IN ('funded','paying','partial')`,
        [current.batchId]
      )
      await refreshBatchCounters(conn, current.batchId)

      const [rows] = await conn.query('SELECT * FROM settlement_items WHERE id = ?', [input.itemId])
      return (rows as SettlementItemRow[])[0]
    })
    return { ok: true, item }
  } catch (error) {
    if (error instanceof TxAbort) {
      const item = await readSettlementItem(input.itemId)
      return {
        ok: false,
        reason: error.reason as 'NOT_FOUND' | 'STATUS_CONFLICT' | 'BATCH_NOT_FUNDED' | 'OVERPAY',
        ...(item ? { item } : {}),
      }
    }
    throw error
  }
}

export type ConfirmItemResult =
  | { ok: true; item: SettlementItemRow; batchStatus: string }
  | {
      ok: false
      reason: 'NOT_FOUND' | 'STATUS_CONFLICT' | 'ORDER_STATE_CONFLICT'
      item?: SettlementItemRow
    }

/**
 * 确认到账（事务）：明细 confirmed + 订单 settled + 佣金 paid + 批次进度回填。
 * 重复确认直接返回已确认结果，不重复执行结算。
 */
export async function confirmSettlementItem(
  itemId: string,
  operatorId: string
): Promise<ConfirmItemResult> {
  const now = formatMySQLDateTime(new Date()) || ''
  try {
    const result = await withTransaction(async (conn) => {
      const current = await readItemForUpdate(conn, itemId)
      if (!current) throw new TxAbort('NOT_FOUND')
      if (current.status === 'confirmed') {
        return { item: current, batchStatus: 'unchanged' }
      }
      if (current.status !== 'paid') throw new TxAbort('STATUS_CONFLICT', current.id)

      const affected = await execUpdate(
        conn,
        `UPDATE settlement_items
         SET status = 'confirmed', confirmedAt = ?, confirmedBy = ?, updatedAt = NOW()
         WHERE id = ? AND status = 'paid'`,
        [now, operatorId, itemId]
      )
      if (affected === 0) throw new TxAbort('STATUS_CONFLICT', current.id)

      // 到账确认即「发放」：按订单实际状态推进，不再要求订单停在 pending_payment。
      // 建批已不再改订单状态，逐笔确认时订单通常仍是 approved；
      // 已结算订单幂等通过（保留原发放时间），其余状态（驳回 / 删除 / 已合并 / 不在本批次）一律拒绝。
      const orderAffected = await execUpdate(
        conn,
        `UPDATE orders SET status = 'settled', settledAt = COALESCE(settledAt, ?), updatedAt = NOW()
         WHERE id = ? AND deleted = 0 AND payoutBatchId = ?
           AND status IN ('approved', 'pending_payment', 'settled')`,
        [now, current.orderId, current.batchId]
      )
      if (orderAffected === 0) throw new TxAbort('ORDER_STATE_CONFLICT', current.orderId)

      if (current.commissionId) {
        await conn.query(
          `UPDATE commissions SET status = 'paid', paidAt = ?
           WHERE id = ? AND status <> 'paid'`,
          [now, current.commissionId]
        )
      } else {
        await conn.query(
          `UPDATE commissions SET status = 'paid', paidAt = ?
           WHERE orderId = ? AND status <> 'paid'`,
          [now, current.orderId]
        )
      }

      const counters = await refreshBatchCounters(conn, current.batchId)
      let batchStatus: string
      if (counters.itemCount > 0 && counters.confirmedItemCount === counters.itemCount) {
        batchStatus = 'completed'
        await conn.query(
          `UPDATE settlement_batches
           SET status = 'completed', completedAt = ?, confirmedAt = ?, updatedAt = NOW()
           WHERE id = ?`,
          [now, now, current.batchId]
        )
      } else if (counters.unsettledCount === 0) {
        batchStatus = 'partial'
        await conn.query(
          `UPDATE settlement_batches SET status = 'partial', updatedAt = NOW() WHERE id = ?`,
          [current.batchId]
        )
      } else {
        batchStatus = 'paying'
        await conn.query(
          `UPDATE settlement_batches SET status = 'paying', updatedAt = NOW()
           WHERE id = ? AND status NOT IN ('completed','canceled')`,
          [current.batchId]
        )
      }

      const [rows] = await conn.query('SELECT * FROM settlement_items WHERE id = ?', [itemId])
      return { item: (rows as SettlementItemRow[])[0], batchStatus }
    })
    return { ok: true, item: result.item, batchStatus: result.batchStatus }
  } catch (error) {
    if (error instanceof TxAbort) {
      const item = await readSettlementItem(itemId)
      return {
        ok: false,
        reason: error.reason as 'NOT_FOUND' | 'STATUS_CONFLICT' | 'ORDER_STATE_CONFLICT',
        ...(item ? { item } : {}),
      }
    }
    throw error
  }
}

export interface InsertVoucherInput {
  id: string
  scope: string
  batchId: string
  itemId: string
  fileUrl: string
  storageKey: string
  fileHash: string
  fileName: string
  mime: string
  size: number
  uploadedBy: string
}

/** 写入凭证；唯一索引 (scope,batchId,itemId,fileHash) 命中时返回 DUPLICATE */
export async function insertSettlementVoucher(
  input: InsertVoucherInput
): Promise<{ ok: true } | { ok: false; reason: 'DUPLICATE' }> {
  try {
    await query(
      `INSERT INTO settlement_vouchers
        (id, scope, batchId, itemId, fileUrl, storageKey, fileHash, fileName, mime, size,
         uploadedBy, uploadedAt, reviewStatus)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'pending')`,
      [
        input.id,
        input.scope,
        input.batchId,
        input.itemId,
        input.fileUrl,
        input.storageKey,
        input.fileHash,
        input.fileName,
        input.mime,
        input.size,
        input.uploadedBy,
      ]
    )
    return { ok: true }
  } catch (error) {
    if (isDuplicateKeyError(error, 'uniq_settlement_vouchers_dedupe')) {
      return { ok: false, reason: 'DUPLICATE' }
    }
    throw error
  }
}

// ============================================
// 对账汇总
// ============================================

export interface SettlementReconciliationParams {
  managerId?: string
  startDate?: string
  endDate?: string
}

export interface SettlementReconciliationSummary {
  batchCount: number
  itemCount: number
  totalPayableCents: number
  fundingConfirmedCents: number
  paidCents: number
  confirmedCents: number
  failedCount: number
  canceledCount: number
}

export interface SettlementReconciliationRow {
  managerId: string
  managerNameSnapshot: string
  batchCount: number
  itemCount: number
  totalPayableCents: number
  fundingConfirmedCents: number
  paidCents: number
  confirmedCents: number
}

export interface SettlementReconciliationResult {
  summary: SettlementReconciliationSummary
  byManager: SettlementReconciliationRow[]
}

export async function getSettlementReconciliation(
  params: SettlementReconciliationParams
): Promise<SettlementReconciliationResult> {
  const where: string[] = ['1 = 1']
  const values: unknown[] = []
  if (params.managerId) {
    where.push('b.managerId = ?')
    values.push(params.managerId)
  }
  if (params.startDate) {
    where.push('b.createdAt >= ?')
    values.push(`${params.startDate} 00:00:00`)
  }
  if (params.endDate) {
    where.push('b.createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${params.endDate} 00:00:00`)
  }
  const whereClause = where.join(' AND ')

  const batchRow = await queryOne<{
    batchCount?: number | string
    totalPayableCents?: number | string
    fundingConfirmedCents?: number | string
  }>(
    `SELECT COUNT(*) AS batchCount,
            COALESCE(SUM(b.totalPayableCents), 0) AS totalPayableCents,
            COALESCE(SUM(CASE WHEN b.fundingConfirmedAt IS NOT NULL
                              THEN COALESCE(b.fundingAmountCents, 0) ELSE 0 END), 0) AS fundingConfirmedCents
     FROM settlement_batches b WHERE ${whereClause}`,
    values
  )

  const itemRow = await queryOne<{
    itemCount?: number | string
    paidCents?: number | string
    confirmedCents?: number | string
    failedCount?: number | string
    canceledCount?: number | string
  }>(
    `SELECT COUNT(*) AS itemCount,
            COALESCE(SUM(i.paidAmountCents), 0) AS paidCents,
            COALESCE(SUM(CASE WHEN i.status = 'confirmed' THEN i.paidAmountCents ELSE 0 END), 0) AS confirmedCents,
            SUM(CASE WHEN i.status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
            SUM(CASE WHEN i.status = 'canceled' THEN 1 ELSE 0 END) AS canceledCount
     FROM settlement_items i
     JOIN settlement_batches b ON b.id = i.batchId
     WHERE ${whereClause}`,
    values
  )

  const byManager = (await query(
    `SELECT b.managerId, b.managerNameSnapshot,
            COUNT(DISTINCT b.id) AS batchCount,
            COUNT(i.id) AS itemCount,
            COALESCE(SUM(b.totalPayableCents), 0) AS totalPayableCents,
            COALESCE(SUM(CASE WHEN b.fundingConfirmedAt IS NOT NULL
                              THEN COALESCE(b.fundingAmountCents, 0) ELSE 0 END), 0) AS fundingConfirmedCents,
            COALESCE(SUM(i.paidAmountCents), 0) AS paidCents,
            COALESCE(SUM(CASE WHEN i.status = 'confirmed' THEN i.paidAmountCents ELSE 0 END), 0) AS confirmedCents
     FROM settlement_batches b
     LEFT JOIN settlement_items i ON i.batchId = b.id
     WHERE ${whereClause}
     GROUP BY b.managerId, b.managerNameSnapshot
     ORDER BY totalPayableCents DESC`,
    values
  )) as Array<Record<string, unknown>>

  return {
    summary: {
      batchCount: Number(batchRow?.batchCount) || 0,
      itemCount: Number(itemRow?.itemCount) || 0,
      totalPayableCents: Number(batchRow?.totalPayableCents) || 0,
      fundingConfirmedCents: Number(batchRow?.fundingConfirmedCents) || 0,
      paidCents: Number(itemRow?.paidCents) || 0,
      confirmedCents: Number(itemRow?.confirmedCents) || 0,
      failedCount: Number(itemRow?.failedCount) || 0,
      canceledCount: Number(itemRow?.canceledCount) || 0,
    },
    byManager: byManager.map((row) => ({
      managerId: String(row.managerId || ''),
      managerNameSnapshot: String(row.managerNameSnapshot || ''),
      batchCount: Number(row.batchCount) || 0,
      itemCount: Number(row.itemCount) || 0,
      totalPayableCents: Number(row.totalPayableCents) || 0,
      fundingConfirmedCents: Number(row.fundingConfirmedCents) || 0,
      paidCents: Number(row.paidCents) || 0,
      confirmedCents: Number(row.confirmedCents) || 0,
    })),
  }
}
