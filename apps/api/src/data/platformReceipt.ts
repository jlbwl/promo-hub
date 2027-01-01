import { query, queryOne, withTransaction } from '../db.js'
import { formatMySQLDateTime } from './utils.js'
import { likeContains } from '../utils/like.js'
import type { TxConn } from './settlement.js'

/**
 * 平台资金台账 · 应收侧数据访问层
 *
 * 约定沿用线下结算：
 * - 金额一律整数分（bigint），数据库返回值可能为字符串，消费方用 Number() 收敛；
 * - 所有改变状态的写入都带 WHERE status = 期望值，禁止先查后改；
 * - 凭证复用 settlement_vouchers（scope = receipt_funding，batchId = receiptId）。
 */

export const RECEIPT_STATUS = {
  UNREGISTERED: 'unregistered',
  REGISTERED: 'registered',
  CONFIRMED: 'confirmed',
} as const

export type ReceiptStatus = (typeof RECEIPT_STATUS)[keyof typeof RECEIPT_STATUS]

export interface PlatformReceiptRow {
  id: string
  receiptNo: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  periodStart: string
  periodEnd: string
  periodKey: string
  systemDueAmountCents: number | string
  grossAmountCents: number | string
  refundAmountCents: number | string
  reversalAmountCents: number | string
  offsetAmountCents: number | string
  dueAmountCents: number | string
  orderCount: number | string
  status: string
  paidAmountCents: number | string | null
  paidAccount: string
  paidVoucherNo: string
  voucherId: string
  registeredBy: string
  registeredAt: string | null
  confirmedBy: string
  confirmedAt: string | null
  reviewRemark: string
  remark: string
  idempotencyKey: string
  createdBy: string
  createdAt: string
  updatedAt: string
  version: number | string
}

export interface PlatformReceiptAdjustmentRow {
  id: string
  receiptId: string
  fromAmountCents: number | string
  toAmountCents: number | string
  source: string
  operatorId: string
  operatorName: string
  remark: string
  createdAt: string
}

function isDuplicateKeyError(error: unknown, indexName?: string): boolean {
  const err = error as { code?: string; errno?: number; message?: string }
  if (err?.code !== 'ER_DUP_ENTRY' && err?.errno !== 1062) return false
  if (!indexName) return true
  return String(err?.message || '').includes(indexName)
}

function parseDate(value: string): string {
  return String(value || '').slice(0, 10)
}

export function buildPeriodKey(periodStart: string, periodEnd: string): string {
  return `${parseDate(periodStart)}_${parseDate(periodEnd)}`
}

/**
 * 系统应缴金额：周期内合格订单渠道价全额 − 已发生冲减 =「当前净应收」。
 *
 * 口径（产品已定，落定不改）：**当前净应收**——永远反映最新净额。
 * 只有「合格订单」按周期截止（reviewedAt 落在周期内）取数；退款 / 冲正 / 抵扣三类冲减
 * **不加时间窗**，周期结束后发生的冲减同样扣减，因此金额不按周期截止时间冻结。
 * 如需追溯某时点的应缴，请用 platform_receipt_adjustments 的调整留痕（from/to 快照）。
 *
 * 渠道价（orders.channelPriceCents）是渠道经理与平台的结算基数，与用户端放单价
 * （orders.productPriceCents，也是佣金基数）相差 CHANNEL_PRICE_DIFF；历史订单没有
 * 渠道价时回退到放单价（差价 0），保证「历史不补价」。
 *
 * 合格订单：orders.deleted = 0，status ∈ approved / pending_payment / settled，
 * reviewedAt 落在 [periodStart 00:00, periodEnd + 1 天)。
 * 冲减（只扣实际发生的，且不限发生时间）：
 * - 退款：order_refunds 中该订单的实退金额（manual / review_reject 都算）；
 * - 冲正：commission_settlements.direction = -1 且 offsetOrderId = '' 的金额；若该订单已有退款记录，
 *   冲正金额不再重复扣（人工退款会同时写退款行与冲正行）；
 * - 抵扣：direction = -1 且 offsetOrderId <> '' 的金额（平台以推广者欠款抵扣其应付佣金），
 *   与冲正分开归类，同一笔负数流水只计一次；
 * - 被驳回订单本身不在合格集合内，全额不计入，也不会再重复扣退款；
 * - 每单应缴下限 0，再汇总，避免单笔冲减超过该单渠道价时倒挂。
 */
export async function computeManagerDueAmount(params: {
  managerId: string
  periodStart: string
  periodEnd: string
}): Promise<{
  amountCents: number
  orderCount: number
  grossAmountCents: number
  refundAmountCents: number
  reversalAmountCents: number
  offsetAmountCents: number
}> {
  const row = await queryOne<{
    orderCount?: number | string
    amountCents?: number | string
    grossAmountCents?: number | string
    refundAmountCents?: number | string
    reversalAmountCents?: number | string
    offsetAmountCents?: number | string
  }>(
    `SELECT COUNT(1) AS orderCount,
            COALESCE(SUM(t.baseCents), 0) AS grossAmountCents,
            COALESCE(SUM(t.refundCents), 0) AS refundAmountCents,
            COALESCE(SUM(t.reversalCents), 0) AS reversalAmountCents,
            COALESCE(SUM(t.offsetCents), 0) AS offsetAmountCents,
            COALESCE(SUM(GREATEST(t.baseCents - t.refundCents - t.reversalCents - t.offsetCents, 0)), 0) AS amountCents
     FROM (
       SELECT CAST(COALESCE(o.channelPriceCents, ROUND(COALESCE(o.productPrice, 0) * 100)) AS SIGNED) AS baseCents,
              COALESCE(r.refundCents, 0) AS refundCents,
              CASE WHEN COALESCE(r.refundCents, 0) > 0 THEN 0 ELSE COALESCE(v.reversalCents, 0) END AS reversalCents,
              COALESCE(v.offsetCents, 0) AS offsetCents
       FROM orders o
       LEFT JOIN (
         SELECT orderId, SUM(amountCents) AS refundCents
         FROM order_refunds
         GROUP BY orderId
       ) r ON r.orderId = o.id
       LEFT JOIN (
         SELECT orderId,
                SUM(CASE WHEN offsetOrderId = '' THEN ABS(amountCents) ELSE 0 END) AS reversalCents,
                SUM(CASE WHEN offsetOrderId <> '' THEN ABS(amountCents) ELSE 0 END) AS offsetCents
         FROM commission_settlements
         WHERE direction = -1
         GROUP BY orderId
       ) v ON v.orderId = o.id
       WHERE o.deleted = 0
         AND o.managerId = ?
         AND o.status IN ('approved', 'pending_payment', 'settled')
         AND o.reviewedAt IS NOT NULL
         AND o.reviewedAt >= ?
         AND o.reviewedAt < DATE_ADD(?, INTERVAL 1 DAY)
     ) t`,
    [
      params.managerId,
      `${parseDate(params.periodStart)} 00:00:00`,
      `${parseDate(params.periodEnd)} 00:00:00`,
    ]
  )
  return {
    amountCents: Number(row?.amountCents) || 0,
    orderCount: Number(row?.orderCount) || 0,
    grossAmountCents: Number(row?.grossAmountCents) || 0,
    refundAmountCents: Number(row?.refundAmountCents) || 0,
    reversalAmountCents: Number(row?.reversalAmountCents) || 0,
    offsetAmountCents: Number(row?.offsetAmountCents) || 0,
  }
}

export interface PlatformReceiptListParams {
  managerId?: string
  status?: string
  keyword?: string
  /** 周期交集筛选下界 */
  periodStart?: string
  /** 周期交集筛选上界 */
  periodEnd?: string
  page?: number
  pageSize?: number
}

const RECEIPT_SELECT = `
  SELECT r.id, r.receiptNo, r.managerId, r.managerNameSnapshot, r.teamName,
         DATE_FORMAT(r.periodStart, '%Y-%m-%d') AS periodStart,
         DATE_FORMAT(r.periodEnd, '%Y-%m-%d') AS periodEnd,
         r.periodKey, r.systemDueAmountCents, r.grossAmountCents, r.refundAmountCents,
         r.reversalAmountCents, r.offsetAmountCents, r.dueAmountCents, r.orderCount, r.status,
         r.paidAmountCents, r.paidAccount, r.paidVoucherNo, r.voucherId,
         r.registeredBy, r.registeredAt, r.confirmedBy, r.confirmedAt,
         r.reviewRemark, r.remark, r.idempotencyKey, r.createdBy, r.createdAt, r.updatedAt, r.version
  FROM platform_receipts r`

/** 应收列表筛选条件：列表与导出共用，避免两处口径漂移 */
function buildPlatformReceiptsWhere(params: PlatformReceiptListParams): {
  whereClause: string
  values: unknown[]
} {
  const where: string[] = ['1 = 1']
  const values: unknown[] = []
  if (params.managerId) {
    where.push('r.managerId = ?')
    values.push(params.managerId)
  }
  if (params.status) {
    const statuses = params.status.split(',').map((s) => s.trim()).filter(Boolean)
    if (statuses.length > 0) {
      where.push(`r.status IN (${statuses.map(() => '?').join(', ')})`)
      values.push(...statuses)
    }
  }
  if (params.keyword) {
    const like = likeContains(params.keyword)
    where.push(
      "(r.receiptNo LIKE ? ESCAPE '!' OR r.managerNameSnapshot LIKE ? ESCAPE '!' OR r.teamName LIKE ? ESCAPE '!')"
    )
    values.push(like, like, like)
  }
  // 周期交集：与筛选区间有重叠即命中，便于跨月周期查询
  if (params.periodStart) {
    where.push('r.periodEnd >= ?')
    values.push(parseDate(params.periodStart))
  }
  if (params.periodEnd) {
    where.push('r.periodStart <= ?')
    values.push(parseDate(params.periodEnd))
  }
  return { whereClause: where.join(' AND '), values }
}

export async function listPlatformReceipts(
  params: PlatformReceiptListParams
): Promise<{ list: PlatformReceiptRow[]; total: number }> {
  const { whereClause, values } = buildPlatformReceiptsWhere(params)
  const page = Math.max(1, params.page || 1)
  const pageSize = Math.min(100, Math.max(1, params.pageSize || 20))

  const countRow = await queryOne<{ total?: number | string }>(
    `SELECT COUNT(1) AS total FROM platform_receipts r WHERE ${whereClause}`,
    values
  )
  const total = Number(countRow?.total) || 0
  if (total === 0) return { list: [], total }

  const list = (await query(
    `${RECEIPT_SELECT}
     WHERE ${whereClause}
     ORDER BY r.periodStart DESC, r.createdAt DESC, r.id DESC
     LIMIT ? OFFSET ?`,
    [...values, pageSize, (page - 1) * pageSize]
  )) as PlatformReceiptRow[]
  return { list, total }
}

export interface PlatformReceiptExportCursor {
  /** 已按 YYYY-MM-DD 归一（与 SELECT 的 DATE_FORMAT 输出一致） */
  periodStart: string
  createdAt: string | Date
  id: string
}

/**
 * 导出专用：按 (periodStart, createdAt, id) 倒序 keyset 分批读取，全量导出不设条数上限。
 * 用游标而非 OFFSET，避免深分页扫描；以 id 兜底排序，保证并发写入时也不重不漏。
 */
export async function listPlatformReceiptsForExport(
  params: PlatformReceiptListParams,
  cursor: PlatformReceiptExportCursor | null,
  limit: number
): Promise<PlatformReceiptRow[]> {
  const { whereClause, values } = buildPlatformReceiptsWhere(params)
  const conditions = [whereClause]
  const queryValues = [...values]
  if (cursor) {
    conditions.push(
      `(r.periodStart < ? OR (r.periodStart = ? AND (r.createdAt < ? OR (r.createdAt = ? AND r.id < ?))))`
    )
    queryValues.push(
      cursor.periodStart,
      cursor.periodStart,
      cursor.createdAt,
      cursor.createdAt,
      cursor.id
    )
  }
  return (await query(
    `${RECEIPT_SELECT}
     WHERE ${conditions.join(' AND ')}
     ORDER BY r.periodStart DESC, r.createdAt DESC, r.id DESC
     LIMIT ?`,
    [...queryValues, limit]
  )) as PlatformReceiptRow[]
}

export async function readPlatformReceipt(id: string): Promise<PlatformReceiptRow | null> {
  return queryOne<PlatformReceiptRow>(`${RECEIPT_SELECT} WHERE r.id = ? LIMIT 1`, [id])
}

export async function readPlatformReceiptByPeriod(
  managerId: string,
  periodStart: string,
  periodEnd: string
): Promise<PlatformReceiptRow | null> {
  return queryOne<PlatformReceiptRow>(
    `${RECEIPT_SELECT} WHERE r.managerId = ? AND r.periodStart = ? AND r.periodEnd = ? LIMIT 1`,
    [managerId, parseDate(periodStart), parseDate(periodEnd)]
  )
}

export async function listPlatformReceiptAdjustments(
  receiptId: string
): Promise<PlatformReceiptAdjustmentRow[]> {
  return (await query(
    `SELECT id, receiptId, fromAmountCents, toAmountCents, source, operatorId, operatorName, remark, createdAt
     FROM platform_receipt_adjustments
     WHERE receiptId = ?
     ORDER BY createdAt ASC, id ASC`,
    [receiptId]
  )) as PlatformReceiptAdjustmentRow[]
}

/** 凭证复用 settlement_vouchers，按 receipt_funding + receiptId 读取 */
export async function readPlatformReceiptVouchers(receiptId: string): Promise<
  Array<{
    id: string
    fileUrl: string
    fileName: string
    mime: string
    size: number | string
    uploadedBy: string
    uploadedAt: string
  }>
> {
  return (await query(
    `SELECT id, fileUrl, fileName, mime, size, uploadedBy, uploadedAt
     FROM settlement_vouchers
     WHERE scope = 'receipt_funding' AND batchId = ?
     ORDER BY uploadedAt ASC, id ASC`,
    [receiptId]
  )) as Array<{
    id: string
    fileUrl: string
    fileName: string
    mime: string
    size: number | string
    uploadedBy: string
    uploadedAt: string
  }>
}

export interface CreatePlatformReceiptInput {
  id: string
  receiptNo: string
  managerId: string
  managerNameSnapshot: string
  teamName: string
  periodStart: string
  periodEnd: string
  systemDueAmountCents: number
  grossAmountCents: number
  refundAmountCents: number
  reversalAmountCents: number
  offsetAmountCents: number
  orderCount: number
  createdBy: string
  remark: string
  idempotencyKey: string
}

/** 已存在的冲突应收单（用于 409 文案与前端提示） */
export interface ReceiptPeriodConflict {
  receiptNo: string
  periodStart: string
  periodEnd: string
}

export type CreatePlatformReceiptResult =
  | { ok: true }
  | {
      ok: false
      reason: 'DUPLICATE_PERIOD' | 'DUPLICATE_OVERLAP' | 'DUPLICATE_NO' | 'DUPLICATE_IDEMPOTENCY'
      conflict?: ReceiptPeriodConflict
    }

/**
 * 新建应收单：默认状态 unregistered，绝不默认已到账。
 *
 * 单事务 + 锁 managers 行：同一经理的建单串行化，避免两个并发请求各自「查不到」后双写，
 * 让周期重叠的应收单穿透重复计缴。检查口径：
 * 1. 精确周期（同经理同起止日）→ DUPLICATE_PERIOD；
 * 2. 周期交集（existing.periodStart <= new.periodEnd AND existing.periodEnd >= new.periodStart，
 *    闭区间，首尾相接也算重叠）→ DUPLICATE_OVERLAP，并带回已有周期；
 * 3. 三个唯一索引（周期 / 单号 / 幂等键）全部保留，作为最后一道兜底。
 */
export async function insertPlatformReceipt(
  input: CreatePlatformReceiptInput
): Promise<CreatePlatformReceiptResult> {
  const now = formatMySQLDateTime(new Date()) || ''
  try {
    return await withTransaction<CreatePlatformReceiptResult>(async (conn) => {
      // 1) 行锁：同一经理的建单请求在这里排队，后到者拿到锁时已能看到先到者提交的结果
      await conn.query('SELECT id FROM managers WHERE id = ? FOR UPDATE', [input.managerId])

      // 2) 事务内重查精确周期（服务层事务外查询只做幂等快路径，兜不住并发）
      //    这里只做普通快照读：本事务的读视图在拿到 managers 行锁之后才创建，
      //    因此能看到先到者已提交的应收单；不加 FOR UPDATE 是为了不产生间隙锁，
      //    否则不同经理并发建单会在 (managerId, periodStart, periodEnd) 索引上互相死锁。
      const [exactRows] = await conn.query(
        `SELECT id FROM platform_receipts
          WHERE managerId = ? AND periodStart = ? AND periodEnd = ?
          LIMIT 1`,
        [input.managerId, parseDate(input.periodStart), parseDate(input.periodEnd)]
      )
      if ((exactRows as unknown[]).length > 0) {
        return { ok: false as const, reason: 'DUPLICATE_PERIOD' as const }
      }

      // 3) 周期交集：闭区间相交即冲突，首尾相接也算重叠
      const [overlapRows] = await conn.query(
        `SELECT receiptNo,
                DATE_FORMAT(periodStart, '%Y-%m-%d') AS periodStart,
                DATE_FORMAT(periodEnd, '%Y-%m-%d') AS periodEnd
           FROM platform_receipts
          WHERE managerId = ? AND periodStart <= ? AND periodEnd >= ?
          ORDER BY periodStart ASC, periodEnd ASC
          LIMIT 1`,
        [input.managerId, parseDate(input.periodEnd), parseDate(input.periodStart)]
      )
      const overlap = (overlapRows as ReceiptPeriodConflict[])[0]
      if (overlap) {
        return { ok: false as const, reason: 'DUPLICATE_OVERLAP' as const, conflict: overlap }
      }

      await conn.query(
        `INSERT INTO platform_receipts
          (id, receiptNo, managerId, managerNameSnapshot, teamName, periodStart, periodEnd, periodKey,
           systemDueAmountCents, grossAmountCents, refundAmountCents, reversalAmountCents, offsetAmountCents,
           dueAmountCents, orderCount, status, idempotencyKey,
           createdBy, remark, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unregistered', ?, ?, ?, ?, ?)`,
        [
          input.id,
          input.receiptNo,
          input.managerId,
          input.managerNameSnapshot,
          input.teamName,
          parseDate(input.periodStart),
          parseDate(input.periodEnd),
          buildPeriodKey(input.periodStart, input.periodEnd),
          input.systemDueAmountCents,
          input.grossAmountCents,
          input.refundAmountCents,
          input.reversalAmountCents,
          input.offsetAmountCents,
          input.systemDueAmountCents,
          input.orderCount,
          input.idempotencyKey,
          input.createdBy,
          input.remark,
          now,
          now,
        ]
      )
      return { ok: true as const }
    })
  } catch (error) {
    if (isDuplicateKeyError(error, 'uniq_platform_receipts_period')) {
      return { ok: false, reason: 'DUPLICATE_PERIOD' }
    }
    if (isDuplicateKeyError(error, 'uniq_platform_receipts_no')) {
      return { ok: false, reason: 'DUPLICATE_NO' }
    }
    if (isDuplicateKeyError(error, 'uniq_platform_receipts_idempotency')) {
      return { ok: false, reason: 'DUPLICATE_IDEMPOTENCY' }
    }
    throw error
  }
}

async function readReceiptForUpdate(conn: TxConn, id: string): Promise<PlatformReceiptRow | null> {
  const [rows] = await conn.query('SELECT * FROM platform_receipts WHERE id = ? FOR UPDATE', [id])
  return (
    ((rows as PlatformReceiptRow[])[0] as PlatformReceiptRow | undefined) || null
  )
}

async function insertAdjustment(
  conn: TxConn,
  input: {
    id: string
    receiptId: string
    fromAmountCents: number
    toAmountCents: number
    source: string
    operatorId: string
    operatorName: string
    remark: string
  }
): Promise<void> {
  await conn.query(
    `INSERT INTO platform_receipt_adjustments
      (id, receiptId, fromAmountCents, toAmountCents, source, operatorId, operatorName, remark, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.receiptId,
      input.fromAmountCents,
      input.toAmountCents,
      input.source,
      input.operatorId,
      input.operatorName,
      input.remark,
      formatMySQLDateTime(new Date()) || '',
    ]
  )
}

export type AdjustReceiptAmountResult =
  | { ok: true; changed: boolean; fromAmountCents: number }
  | { ok: false; reason: 'NOT_FOUND' | 'STATUS_CONFLICT' }

/**
 * 人工调整应缴金额（仅 unregistered 可调）。
 * 调整前后值与操作人写入 platform_receipt_adjustments，作为留痕。
 */
export async function adjustPlatformReceiptAmount(input: {
  receiptId: string
  toAmountCents: number
  adjustmentId: string
  operatorId: string
  operatorName: string
  remark: string
}): Promise<AdjustReceiptAmountResult> {
  try {
    return await withTransaction(async (conn) => {
      const receipt = await readReceiptForUpdate(conn, input.receiptId)
      if (!receipt) throw Object.assign(new Error('NOT_FOUND'), { reason: 'NOT_FOUND' })
      if (receipt.status !== RECEIPT_STATUS.UNREGISTERED) {
        throw Object.assign(new Error('STATUS_CONFLICT'), { reason: 'STATUS_CONFLICT' })
      }
      const from = Number(receipt.dueAmountCents) || 0
      if (from === input.toAmountCents) {
        return { ok: true as const, changed: false, fromAmountCents: from }
      }
      await conn.query(
        'UPDATE platform_receipts SET dueAmountCents = ?, updatedAt = NOW(), version = version + 1 WHERE id = ? AND status = ?',
        [input.toAmountCents, input.receiptId, RECEIPT_STATUS.UNREGISTERED]
      )
      await insertAdjustment(conn, {
        id: input.adjustmentId,
        receiptId: input.receiptId,
        fromAmountCents: from,
        toAmountCents: input.toAmountCents,
        source: 'manual',
        operatorId: input.operatorId,
        operatorName: input.operatorName,
        remark: input.remark,
      })
      return { ok: true as const, changed: true, fromAmountCents: from }
    })
  } catch (error) {
    const reason = (error as { reason?: string }).reason
    if (reason === 'NOT_FOUND') return { ok: false, reason: 'NOT_FOUND' }
    if (reason === 'STATUS_CONFLICT') return { ok: false, reason: 'STATUS_CONFLICT' }
    throw error
  }
}

export type RecalculateReceiptResult =
  | { ok: true; changed: boolean; fromAmountCents: number; toAmountCents: number; orderCount: number }
  | { ok: false; reason: 'NOT_FOUND' | 'STATUS_CONFLICT' }

/** 系统重算应缴金额（仅 unregistered），金额变化时同样写入调整留痕 */
export async function recalculatePlatformReceiptDue(input: {
  receiptId: string
  systemDueAmountCents: number
  grossAmountCents: number
  refundAmountCents: number
  reversalAmountCents: number
  offsetAmountCents: number
  orderCount: number
  adjustmentId: string
  operatorId: string
  operatorName: string
  remark: string
}): Promise<RecalculateReceiptResult> {
  try {
    return await withTransaction(async (conn) => {
      const receipt = await readReceiptForUpdate(conn, input.receiptId)
      if (!receipt) throw Object.assign(new Error('NOT_FOUND'), { reason: 'NOT_FOUND' })
      if (receipt.status !== RECEIPT_STATUS.UNREGISTERED) {
        throw Object.assign(new Error('STATUS_CONFLICT'), { reason: 'STATUS_CONFLICT' })
      }
      const from = Number(receipt.dueAmountCents) || 0
      const changed = from !== input.systemDueAmountCents
      await conn.query(
        `UPDATE platform_receipts
         SET systemDueAmountCents = ?, grossAmountCents = ?, refundAmountCents = ?,
             reversalAmountCents = ?, offsetAmountCents = ?, dueAmountCents = ?, orderCount = ?,
             updatedAt = NOW(), version = version + 1
         WHERE id = ? AND status = ?`,
        [
          input.systemDueAmountCents,
          input.grossAmountCents,
          input.refundAmountCents,
          input.reversalAmountCents,
          input.offsetAmountCents,
          input.systemDueAmountCents,
          input.orderCount,
          input.receiptId,
          RECEIPT_STATUS.UNREGISTERED,
        ]
      )
      if (changed) {
        await insertAdjustment(conn, {
          id: input.adjustmentId,
          receiptId: input.receiptId,
          fromAmountCents: from,
          toAmountCents: input.systemDueAmountCents,
          source: 'recalculate',
          operatorId: input.operatorId,
          operatorName: input.operatorName,
          remark: input.remark,
        })
      }
      return {
        ok: true as const,
        changed,
        fromAmountCents: from,
        toAmountCents: input.systemDueAmountCents,
        orderCount: input.orderCount,
      }
    })
  } catch (error) {
    const reason = (error as { reason?: string }).reason
    if (reason === 'NOT_FOUND') return { ok: false, reason: 'NOT_FOUND' }
    if (reason === 'STATUS_CONFLICT') return { ok: false, reason: 'STATUS_CONFLICT' }
    throw error
  }
}

export interface RegisterReceiptPaymentInput {
  receiptId: string
  amountCents: number
  paidAccount: string
  paidVoucherNo: string
  voucherId: string
  operatorId: string
}

/** 经理登记付款：仅 unregistered → registered，不改确认信息 */
export async function registerPlatformReceiptPayment(
  input: RegisterReceiptPaymentInput
): Promise<boolean> {
  const result = await query(
    `UPDATE platform_receipts
     SET status = ?, paidAmountCents = ?, paidAccount = ?, paidVoucherNo = ?, voucherId = ?,
         registeredBy = ?, registeredAt = ?, reviewRemark = '', updatedAt = NOW(), version = version + 1
     WHERE id = ? AND status = ?`,
    [
      RECEIPT_STATUS.REGISTERED,
      input.amountCents,
      input.paidAccount,
      input.paidVoucherNo,
      input.voucherId,
      input.operatorId,
      formatMySQLDateTime(new Date()) || '',
      input.receiptId,
      RECEIPT_STATUS.UNREGISTERED,
    ]
  )
  return Number((result as { affectedRows?: number }).affectedRows || 0) > 0
}

export type ReviewReceiptResult = 'ok' | 'STATUS_CONFLICT'

/** 平台复核：approve → confirmed；reject → 退回 unregistered 并清空登记信息 */
export async function reviewPlatformReceipt(input: {
  receiptId: string
  action: 'approve' | 'reject'
  operatorId: string
  remark: string
}): Promise<ReviewReceiptResult> {
  if (input.action === 'approve') {
    const result = await query(
      `UPDATE platform_receipts
       SET status = ?, confirmedBy = ?, confirmedAt = ?, reviewRemark = ?,
           updatedAt = NOW(), version = version + 1
       WHERE id = ? AND status = ?`,
      [
        RECEIPT_STATUS.CONFIRMED,
        input.operatorId,
        formatMySQLDateTime(new Date()) || '',
        input.remark,
        input.receiptId,
        RECEIPT_STATUS.REGISTERED,
      ]
    )
    return Number((result as { affectedRows?: number }).affectedRows || 0) > 0
      ? 'ok'
      : 'STATUS_CONFLICT'
  }

  const result = await query(
    `UPDATE platform_receipts
     SET status = ?, paidAmountCents = NULL, paidAccount = '', paidVoucherNo = '', voucherId = '',
         registeredBy = '', registeredAt = NULL, reviewRemark = ?, confirmedBy = '', confirmedAt = NULL,
         updatedAt = NOW(), version = version + 1
     WHERE id = ? AND status = ?`,
    [RECEIPT_STATUS.UNREGISTERED, input.remark, input.receiptId, RECEIPT_STATUS.REGISTERED]
  )
  return Number((result as { affectedRows?: number }).affectedRows || 0) > 0
    ? 'ok'
    : 'STATUS_CONFLICT'
}
