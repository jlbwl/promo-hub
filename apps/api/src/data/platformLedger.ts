import { query } from '../db.js'
import { likeContains } from '../utils/like.js'

/**
 * 平台资金台账 · 净额对账数据层（只读）
 *
 * 两个来源各自聚合、各给日期列，不做同日配对：
 * - 应收：platform_receipts，按经理 + 团队汇总，日期取「审核期间」的起止；
 * - 应付：commission_settlements + commission_settlement_operations 的 mark_paid，
 *   沿用第一步的「最后一笔动作必须是 mark_paid」守卫，日期取实际打款日。
 *
 * 佣金核销页仍按流水逐笔呈现，是唯一事实源；这里是经营口径汇总，不产生新流水。
 */

export interface LedgerQueryParams {
  managerId?: string
  keyword?: string
  /** 日期下界：应收按周期交集，应付按打款日 */
  startDate?: string
  /** 日期上界：应收按周期交集，应付按打款日 */
  endDate?: string
}

export interface ReceivableLedgerRow {
  managerId: string
  managerNameSnapshot: string
  teamName: string
  receiptCount: number | string
  periodStart: string
  periodEnd: string
  dueCents: number | string
  receivedCents: number | string
  pendingCents: number | string
}

export interface PayableLedgerRow {
  managerId: string
  managerNameSnapshot: string
  teamName: string
  itemCount: number | string
  amountCents: number | string
  prepayCents: number | string
  tailCents: number | string
  firstPayDate: string
  lastPayDate: string
}

function parseDate(value: string): string {
  return String(value || '').slice(0, 10)
}

/** 应收按经理 + 团队汇总：已收只认「已确认到账」，待收 = 应缴 − 已收 */
export async function listReceivableLedger(
  params: LedgerQueryParams
): Promise<ReceivableLedgerRow[]> {
  const where: string[] = ['1 = 1']
  const values: unknown[] = []
  if (params.managerId) {
    where.push('r.managerId = ?')
    values.push(params.managerId)
  }
  if (params.startDate) {
    where.push('r.periodEnd >= ?')
    values.push(parseDate(params.startDate))
  }
  if (params.endDate) {
    where.push('r.periodStart <= ?')
    values.push(parseDate(params.endDate))
  }
  if (params.keyword) {
    const like = likeContains(params.keyword)
    where.push(
      "(r.managerNameSnapshot LIKE ? ESCAPE '!' OR r.teamName LIKE ? ESCAPE '!')"
    )
    values.push(like, like)
  }
  return (await query(
    `SELECT r.managerId AS managerId,
            MAX(r.managerNameSnapshot) AS managerNameSnapshot,
            COALESCE(r.teamName, '') AS teamName,
            COUNT(1) AS receiptCount,
            DATE_FORMAT(MIN(r.periodStart), '%Y-%m-%d') AS periodStart,
            DATE_FORMAT(MAX(r.periodEnd), '%Y-%m-%d') AS periodEnd,
            SUM(CAST(r.dueAmountCents AS SIGNED)) AS dueCents,
            SUM(CASE WHEN r.status = 'confirmed'
                     THEN CAST(COALESCE(r.paidAmountCents, 0) AS SIGNED) ELSE 0 END) AS receivedCents,
            SUM(CAST(r.dueAmountCents AS SIGNED))
              - SUM(CASE WHEN r.status = 'confirmed'
                         THEN CAST(COALESCE(r.paidAmountCents, 0) AS SIGNED) ELSE 0 END) AS pendingCents
     FROM platform_receipts r
     WHERE ${where.join(' AND ')}
     GROUP BY r.managerId, r.teamName`,
    values
  )) as ReceivableLedgerRow[]
}

/**
 * 应付按经理 + 团队汇总：只统计最后一笔动作为 mark_paid 的预付/尾款，
 * 已被冲正/抵扣的不计入；日期取实际打款日范围，与应收审核期间各自独立。
 */
export async function listPayableLedger(params: LedgerQueryParams): Promise<PayableLedgerRow[]> {
  const where: string[] = [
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
  if (params.managerId) {
    where.push("COALESCE(o.managerId, '') = ?")
    values.push(params.managerId)
  }
  if (params.startDate) {
    where.push('op.createdAt >= ?')
    values.push(`${parseDate(params.startDate)} 00:00:00`)
  }
  if (params.endDate) {
    where.push('op.createdAt < DATE_ADD(?, INTERVAL 1 DAY)')
    values.push(`${parseDate(params.endDate)} 00:00:00`)
  }
  if (params.keyword) {
    const like = likeContains(params.keyword)
    where.push(
      "(COALESCE(m.name, m.teamName, o.managerId, '') LIKE ? ESCAPE '!' OR COALESCE(o.teamName, '') LIKE ? ESCAPE '!')"
    )
    values.push(like, like)
  }
  return (await query(
    `SELECT COALESCE(o.managerId, '') AS managerId,
            MAX(COALESCE(m.name, m.teamName, o.managerId, '')) AS managerNameSnapshot,
            COALESCE(o.teamName, '') AS teamName,
            COUNT(DISTINCT cs.id) AS itemCount,
            SUM(CAST(cs.amountCents AS SIGNED)) AS amountCents,
            SUM(CASE WHEN cs.settleStage = 'prepay'
                     THEN CAST(cs.amountCents AS SIGNED) ELSE 0 END) AS prepayCents,
            SUM(CASE WHEN cs.settleStage = 'tail'
                     THEN CAST(cs.amountCents AS SIGNED) ELSE 0 END) AS tailCents,
            DATE_FORMAT(MIN(op.createdAt), '%Y-%m-%d') AS firstPayDate,
            DATE_FORMAT(MAX(op.createdAt), '%Y-%m-%d') AS lastPayDate
     FROM commission_settlement_operations op
     JOIN commission_settlements cs ON cs.id = op.settlementId
     JOIN orders o ON o.id = cs.orderId
     LEFT JOIN managers m ON m.id = o.managerId
     WHERE ${where.join(' AND ')}
     GROUP BY COALESCE(o.managerId, ''), o.teamName`,
    values
  )) as PayableLedgerRow[]
}
