import type { TxConn } from './settlement.js'

/**
 * 尾款打款双重前置（Q6' 已决策，方案 §12.7）。
 *
 * 尾款打款必须同时满足：
 * - A 复核通过：源批次 `settlement_batches.status ∈ ('completed','funded')`；
 * - B 交款确认：`fundingConfirmedAt IS NOT NULL` 且 `fundingConfirmedBy` 非空。
 *
 * 判定必须在打款事务内、并对批次行加锁：
 * 「确认尾款 → 撤销批次 → 仍打款」的窗口只有事务内二次校验能关掉。
 * 不提供任何旁路（P1 无 force 参数）。
 */

export type BatchPayoutGateReason =
  | 'BATCH_MISSING'
  | 'BATCH_NOT_REVIEWED'
  | 'BATCH_FUNDING_NOT_CONFIRMED'

export type BatchPayoutMissingCondition = 'REVIEW' | 'FUNDING'

export interface BatchPayoutGateBlocked {
  ok: false
  reason: BatchPayoutGateReason
  batchId: string
  batchNo: string
  missingConditions: BatchPayoutMissingCondition[]
}

export type BatchPayoutGateResult = { ok: true; batchId: string; batchNo: string } | BatchPayoutGateBlocked

interface BatchGateRow {
  id?: string
  batchNo?: string
  status?: string | null
  fundingConfirmedAt?: string | Date | null
  fundingConfirmedBy?: string | null
}

function toGate(row: BatchGateRow | undefined): BatchPayoutGateResult {
  const batchId = String(row?.id || '')
  const batchNo = String(row?.batchNo || '')
  const status = String(row?.status || '')
  const reviewed = status === 'completed' || status === 'funded'
  const fundingConfirmed = !!row?.fundingConfirmedAt && !!String(row.fundingConfirmedBy || '').trim()

  const missingConditions: BatchPayoutMissingCondition[] = []
  if (!reviewed) missingConditions.push('REVIEW')
  if (!fundingConfirmed) missingConditions.push('FUNDING')

  if (missingConditions.length === 0) return { ok: true, batchId, batchNo }
  return {
    ok: false,
    reason: !reviewed ? 'BATCH_NOT_REVIEWED' : 'BATCH_FUNDING_NOT_CONFIRMED',
    batchId,
    batchNo,
    missingConditions,
  }
}

/** 锁定并读取批次行（同一事务内串行化复核/撤批/打款） */
async function lockBatchTx(conn: TxConn, batchId: string): Promise<BatchPayoutGateResult> {
  const [rows] = await conn.query(
    `SELECT id, batchNo, status, fundingConfirmedAt, fundingConfirmedBy
       FROM settlement_batches WHERE id = ? LIMIT 1 FOR UPDATE`,
    [batchId]
  )
  const row = (rows as BatchGateRow[])[0]
  if (!row?.id) {
    return { ok: false, reason: 'BATCH_MISSING', batchId, batchNo: '', missingConditions: ['REVIEW', 'FUNDING'] }
  }
  return toGate(row)
}

/** 单笔订单尾款：经 orders.payoutBatchId 定位源批次并校验 A+B */
export async function assertOrderPayoutBatchReadyTx(
  conn: TxConn,
  orderId: string
): Promise<BatchPayoutGateResult> {
  const [orderRows] = await conn.query(
    'SELECT payoutBatchId FROM orders WHERE id = ? AND deleted = 0 LIMIT 1',
    [orderId]
  )
  const payoutBatchId = String((orderRows as Array<{ payoutBatchId?: string | null }>)[0]?.payoutBatchId || '')
  if (!payoutBatchId) {
    return { ok: false, reason: 'BATCH_MISSING', batchId: '', batchNo: '', missingConditions: ['REVIEW', 'FUNDING'] }
  }
  return lockBatchTx(conn, payoutBatchId)
}

/** 团队尾款：直接按 sourceBatchId 校验 A+B */
export async function assertBatchPayoutReadyTx(
  conn: TxConn,
  batchId: string
): Promise<BatchPayoutGateResult> {
  if (!batchId) {
    return { ok: false, reason: 'BATCH_MISSING', batchId: '', batchNo: '', missingConditions: ['REVIEW', 'FUNDING'] }
  }
  return lockBatchTx(conn, batchId)
}

/** 拦截文案与业务码（§12.7），服务层直接用于 409 响应 */
export const BATCH_PAYOUT_GATE_MESSAGES: Record<BatchPayoutGateReason, string> = {
  BATCH_NOT_REVIEWED: '尾款打款被拦截：源批次尚未复核通过，请先在「结算管理 - 批次」完成复核',
  BATCH_FUNDING_NOT_CONFIRMED: '尾款打款被拦截：源批次尚未完成交款确认，请先确认经理交款后再打尾款',
  BATCH_MISSING: '该订单尚未加入结算批次，无法确认平台已收款，暂不允许打尾款',
}
