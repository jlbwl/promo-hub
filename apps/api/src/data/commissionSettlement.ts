import { randomUUID } from 'node:crypto'
import type { OrderCommissionStage, OrderCommissionSummary } from '@promo/shared'
import { query, queryOne, withTransaction } from '../db.js'
import logger from '../utils/logger.js'
import { beijingWallClockToIso } from './utils.js'
import { likeContains } from '../utils/like.js'
import { TxAbort, type TxConn } from './settlement.js'
import { assertOrderPayoutBatchReadyTx } from './settlementPayoutGate.js'
import { upsertOrderReceipt } from './dailyOrderReceipt.js'
import type { CommissionSnapshotDraft } from '../utils/commissionSnapshot.js'
import { toYuan } from '../utils/moneyDualWrite.js'

/**
 * 佣金分阶段结算数据层（M2：快照 + 预付）。
 *
 * - commission_snapshots：订单佣金计算快照，下单时写入，只读不改；
 * - commission_settlements：分期结算流水，预付阶段每单最多一条；
 * - commission_settlement_operations：核销动作流水，结算状态由动作推导
 *   （表本身没有 status 列）。
 *
 * M2 实现预付生成/取消；M3 增加尾款生成与 settled 语义；
 * M4 实现后台核销；M5 增加人工退款冲正与抵扣。
 */

/** 单个结算阶段的状态推导结果 */
export type CommissionStageState = 'pending' | 'paid' | 'canceled' | 'reversed' | 'offset'

type PrepayState = CommissionStageState
type PrepaySkipReason = 'SNAPSHOT_MISSING' | 'PREPAY_DISABLED' | 'ORDER_IN_LEGACY_BATCH'
export type TailSkipReason = 'SNAPSHOT_MISSING' | 'TAIL_DISABLED' | 'ORDER_IN_LEGACY_BATCH'

export interface CommissionSnapshotRow {
  id: string
  orderId: string
  productId: string
  productNameSnapshot: string
  productPriceCents: number | string
  /** 渠道价（分）：经理→平台结算基数；迁移前的快照为 NULL，读取时按 productPriceCents 兜底 */
  channelPriceCents?: number | string | null
  prepayRatio: number | string | null
  prepayAmountCents: number | string
  tailAmountCents: number | string
  calcFactors: string | null
  createdAt: string | Date | null
}

export interface CommissionSettlementRow {
  id: string
  orderId: string
  commissionId: string
  snapshotId: string
  settleStage: string
  amountCents: number | string
  direction: number | string
  reversalOfId: string
  offsetOrderId: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  productNameSnapshot: string
  idempotencyKey: string
  createdBy: string
  createdAt: string | Date | null
  /** 最后一笔核销动作为 mark_paid 时的打款时间；其他动作会清空 */
  paidAt: string | Date | null
}

export interface CommissionOperationRow {
  id: string
  settlementId: string
  orderId: string
  action: string
  amountCents: number | string
  voucherId: string
  operatorId: string
  operatorName: string
  operatorRole: string
  ip: string
  userAgent: string
  remark: string
  createdAt: string | Date | null
}

export interface PrepayView {
  settlementId: string
  amountCents: number
  status: PrepayState
  idempotencyKey: string
  createdAt: string
}

export interface MarkOrderReceivedInput {
  orderId: string
  received: boolean
  /**
   * 收单备注（仅标记已收单时写入）。
   * 悬挂在订单本身，取消收单不删除；undefined 表示本次不改备注。
   */
  remark?: string
  adminId: string
  adminName: string
  operatorRole: string
  ip: string
  userAgent: string
}

export type MarkOrderReceivedResult =
  | {
      ok: true
      received: boolean
      receivedAt: string | null
      receivedByName: string
      prepay: PrepayView | null
      skipReason?: PrepaySkipReason
    }
  | { ok: false; reason: 'ORDER_NOT_MARKABLE' | 'PREPAY_ALREADY_PAID' }

export interface TailView {
  settlementId: string
  amountCents: number
  status: CommissionStageState
  idempotencyKey: string
  createdAt: string
}

export interface MarkOrderCompletedInput {
  orderId: string
  adminId: string
  adminName: string
  operatorRole: string
  ip: string
  userAgent: string
}

export type MarkOrderCompletedResult =
  | {
      ok: true
      completedAt: string
      tail: TailView | null
      skipReason?: TailSkipReason
      settled: boolean
    }
  | {
      ok: false
      reason: 'ORDER_NOT_COMPLETABLE' | 'ORDER_REJECTED' | 'ORDER_ALREADY_SETTLED' | 'PREPAY_NOT_GENERATED'
    }

/** 审核驳回触发的预付款应退款任务 */
export interface PrepayRefundTaskRow {
  id: string
  orderId: string
  settlementId: string
  amountCents: number | string
  status: string
  reason: string
  source: string
  refundId: string
  refundNo: string
  handledBy: string
  handledAt: string | Date | null
  handledRemark?: string
  teamSettlementId?: string
  createdBy: string
  createdAt: string | Date | null
}

export interface PrepayRefundTaskListItem extends PrepayRefundTaskRow {
  payeeName: string
  payeePhone: string
  payeeAccount: string
  productName: string
}

export interface PrepayRefundTaskFilters {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}

export interface PrepayRefundTaskListResult {
  list: PrepayRefundTaskListItem[]
  total: number
  page: number
  pageSize: number
}

export interface RejectOrderSettlementInput extends SettlementOperatorFields {
  orderId: string
  reason: string
}

export type RejectOrderSettlementResult =
  | {
      ok: true
      refundTask: PrepayRefundTaskRow | null
      canceledTail: boolean
      canceledPrepay: boolean
      refundAmountCents: number
    }
  | { ok: false; reason: 'ORDER_NOT_FOUND' | 'ORDER_IN_LEGACY_BATCH' }

export interface RegisterPrepayRefundInput extends SettlementOperatorFields {
  taskId: string
  refundNo: string
  refundedAt: string
  remark: string
}

export type RegisterPrepayRefundResult =
  | { ok: true; task: PrepayRefundTaskRow; refundId: string }
  | {
      ok: false
      reason: 'TASK_NOT_FOUND' | 'ALREADY_REFUNDED' | 'ALREADY_OFFSET' | 'REFUND_NO_EXISTS'
    }

interface MarkableOrderTxRow {
  id: string
  payoutBatchId: string | null
  userName: string | null
  userPhone: string | null
  fundAccount: string | null
  productName: string | null
  optionLabel: string | null
}

function isDuplicateKeyError(error: unknown, indexName?: string): boolean {
  const err = error as { code?: string; errno?: number; message?: string }
  if (err?.code !== 'ER_DUP_ENTRY' && err?.errno !== 1062) return false
  if (!indexName) return true
  return String(err?.message || '').includes(indexName)
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** 读路径时间字段统一转 ISO 瞬时（口径 A），避免前端二次 +8 */
function toDateTimeString(value: unknown): string {
  if (!value) return ''
  return beijingWallClockToIso(value instanceof Date ? value : String(value))
}

/**
 * 由核销动作推导单阶段状态，统一以「最后一笔动作」为准：
 * reverse/offset 为终态；mark_paid 为已打款；cancel 为已取消；restore 或无动作视为待打款。
 *
 * 注意：actions 必须按 createdAt ASC, id ASC 排序（与查询口径一致）。
 * 该口径与 commission_settlements.paidAt 的不变式一致：
 * paidAt 非空 ⇔ 最后一笔动作是 mark_paid。
 */
export function deriveStageState(actions: readonly string[]): CommissionStageState {
  const last = actions.length > 0 ? actions[actions.length - 1] : ''
  if (last === 'reverse') return 'reversed'
  if (last === 'offset') return 'offset'
  if (last === 'mark_paid') return 'paid'
  if (last === 'cancel') return 'canceled'
  return 'pending'
}

/** 预付状态推导（保留原导出名，内部复用 deriveStageState） */
export function derivePrepayState(actions: readonly string[]): PrepayState {
  return deriveStageState(actions)
}

/** 下单事务内写入佣金快照；订单与快照必须同生共死，撞唯一键直接抛错回滚 */
export async function insertCommissionSnapshotTx(
  conn: TxConn,
  draft: CommissionSnapshotDraft
): Promise<void> {
  await conn.query(
    `INSERT INTO commission_snapshots
      (id, orderId, productId, productNameSnapshot, productPriceCents, productPrice,
       channelPriceCents, channelPrice, prepayRatio,
       prepayAmountCents, prepayAmount, tailAmountCents, tailAmount,
       basePrepayRatio, levelBonusPoints, specialBonusPoints, levelCodeSnapshot, prepayFrozenSnapshot,
       calcFactors, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      draft.id,
      draft.orderId,
      draft.productId,
      draft.productNameSnapshot,
      draft.productPriceCents,
      toYuan(draft.productPriceCents),
      draft.channelPriceCents,
      toYuan(draft.channelPriceCents),
      draft.prepayRatio,
      draft.prepayAmountCents,
      toYuan(draft.prepayAmountCents),
      draft.tailAmountCents,
      toYuan(draft.tailAmountCents),
      draft.basePrepayRatio === undefined ? draft.prepayRatio : draft.basePrepayRatio,
      draft.levelBonusPoints ?? 0,
      draft.specialBonusPoints ?? 0,
      draft.levelCodeSnapshot ?? '',
      draft.prepayFrozenSnapshot ? 1 : 0,
      JSON.stringify(draft.calcFactors),
    ]
  )
}

export async function readCommissionSnapshotByOrderId(
  orderId: string
): Promise<CommissionSnapshotRow | null> {
  return queryOne<CommissionSnapshotRow>(
    'SELECT * FROM commission_snapshots WHERE orderId = ? LIMIT 1',
    [orderId]
  )
}

export async function readCommissionSettlementsByOrderId(
  orderId: string
): Promise<CommissionSettlementRow[]> {
  return (await query(
    'SELECT * FROM commission_settlements WHERE orderId = ? ORDER BY createdAt ASC, id ASC',
    [orderId]
  )) as CommissionSettlementRow[]
}

export async function readCommissionOperationsBySettlementIds(
  settlementIds: string[]
): Promise<CommissionOperationRow[]> {
  const ids = [...new Set(settlementIds.filter(Boolean))]
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  return (await query(
    `SELECT * FROM commission_settlement_operations
     WHERE settlementId IN (${placeholders})
     ORDER BY createdAt ASC, id ASC`,
    ids
  )) as CommissionOperationRow[]
}

async function readActionsTx(conn: TxConn, settlementId: string): Promise<string[]> {
  const [rows] = await conn.query(
    'SELECT action FROM commission_settlement_operations WHERE settlementId = ? ORDER BY createdAt ASC, id ASC',
    [settlementId]
  )
  return (rows as Array<{ action?: string }>).map((row) => row.action || '').filter(Boolean)
}

/** 核销动作的操作人字段（标记已打款 / 取消 / 恢复共用） */
export interface SettlementOperatorFields {
  adminId: string
  adminName: string
  operatorRole: string
  ip: string
  userAgent: string
}

export async function insertOperationTx(
  conn: TxConn,
  input: {
    settlementId: string
    orderId: string
    action: 'mark_paid' | 'cancel' | 'restore' | 'reverse' | 'offset'
    amountCents: number
    voucherId?: string
    operator: SettlementOperatorFields
    remark: string
  }
): Promise<void> {
  await conn.query(
    `INSERT INTO commission_settlement_operations
      (id, settlementId, orderId, action, amountCents, voucherId, operatorId, operatorName,
       operatorRole, ip, userAgent, remark, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      `cso_${randomUUID().replace(/-/g, '')}`,
      input.settlementId,
      input.orderId,
      input.action,
      input.amountCents,
      input.voucherId || '',
      input.operator.adminId,
      input.operator.adminName,
      input.operator.operatorRole,
      input.operator.ip,
      input.operator.userAgent,
      input.remark,
    ]
  )
  // 统一状态口径：paidAt 非空 ⇔ 最后一笔动作是 mark_paid
  if (input.action === 'mark_paid') {
    await conn.query(
      `UPDATE commission_settlements SET paidAt = NOW() WHERE id = ?`,
      [input.settlementId]
    )
  } else {
    await conn.query(
      `UPDATE commission_settlements SET paidAt = NULL WHERE id = ?`,
      [input.settlementId]
    )
  }
}

/** 收单标记唯一实现在 dailyOrderReceipt，这里只做事务内调用 + 展示口径转换 */
async function upsertReceiptTx(
  conn: TxConn,
  input: MarkOrderReceivedInput
): Promise<{ markedAt: string; markedByName: string }> {
  const row = await upsertOrderReceipt(input.orderId, input.adminId, input.adminName, conn)
  return {
    markedAt: toDateTimeString(row.markedAt),
    markedByName: row.markedByName || input.adminName,
  }
}

function toPrepayView(row: CommissionSettlementRow, status: PrepayState): PrepayView {
  return {
    settlementId: row.id,
    amountCents: Number(row.amountCents) || 0,
    status,
    idempotencyKey: row.idempotencyKey,
    createdAt: toDateTimeString(row.createdAt),
  }
}

async function readStageSettlementTx(
  conn: TxConn,
  orderId: string,
  stage: 'prepay' | 'tail'
): Promise<CommissionSettlementRow | null> {
  const [rows] = await conn.query(
    `SELECT * FROM commission_settlements
     WHERE orderId = ? AND settleStage = ? AND reversalOfId = ''
     LIMIT 1 FOR UPDATE`,
    [orderId, stage]
  )
  return ((rows as CommissionSettlementRow[])[0] as CommissionSettlementRow | undefined) || null
}

async function readPrepayTx(
  conn: TxConn,
  orderId: string
): Promise<CommissionSettlementRow | null> {
  return readStageSettlementTx(conn, orderId, 'prepay')
}

/**
 * 标记/取消已收单 + 预付流水（单事务）。
 *
 * 规则：
 * - 重复标记幂等，不会产生第二条预付；
 * - 标记已收单时同步把订单补为已交单（微信群交单场景），取消收单不回退交单标记；
 * - 未配置比例（快照缺失 / NULL / 0）不生成预付，仅写收单标记；
 * - 已在旧结算批次的订单不再生成预付，避免两套流程重复结算；
 * - 取消时若预付已打款则拒绝；否则写 cancel 动作；
 * - 取消后再次标记写 restore，不删除历史动作，保留审计轨迹。
 */
export async function markOrderReceivedTx(
  input: MarkOrderReceivedInput
): Promise<MarkOrderReceivedResult> {
  try {
    return await withTransaction(async (conn) => {
      const [orderRows] = await conn.query(
        `SELECT id, payoutBatchId, userName, userPhone, fundAccount, productName, optionLabel
         FROM orders
         WHERE id = ? AND deleted = 0 AND status <> 'merged'
         LIMIT 1 FOR UPDATE`,
        [input.orderId]
      )
      const order = (orderRows as MarkableOrderTxRow[])[0]
      if (!order) {
        return { ok: false, reason: 'ORDER_NOT_MARKABLE' }
      }

      // 收单备注与收单标记同事务写入：要么都成功，要么都不生效
      if (input.received && input.remark !== undefined) {
        await conn.query('UPDATE orders SET remark = ? WHERE id = ?', [input.remark, input.orderId])
      }

      const prepay = await readPrepayTx(conn, input.orderId)

      if (input.received) {
        const receipt = await upsertReceiptTx(conn, input)

        // 收单即视为已交单：管理后台直接收下微信群报数的订单时同步补交单标记，
        // 保证「已收单」与「已交单」标签联动。只补提交状态字段，已有交单时间保留原值。
        await conn.query(
          `UPDATE orders o
           JOIN daily_order_receipts r ON r.orderId = o.id
           SET o.submitted = 1, o.submittedAt = COALESCE(o.submittedAt, r.markedAt)
           WHERE o.id = ? AND o.submitted = 0`,
          [input.orderId]
        )

        if (prepay) {
          const actions = await readActionsTx(conn, prepay.id)
          const status = derivePrepayState(actions)
          if (status === 'canceled') {
            await insertOperationTx(conn, {
              settlementId: prepay.id,
              orderId: input.orderId,
              action: 'restore',
              amountCents: Number(prepay.amountCents) || 0,
              operator: input,
              remark: '重新标记已收单，恢复预付结算',
            })
            return {
              ok: true,
              received: true,
              receivedAt: receipt.markedAt,
              receivedByName: receipt.markedByName,
              prepay: toPrepayView(prepay, 'pending'),
            }
          }
          return {
            ok: true,
            received: true,
            receivedAt: receipt.markedAt,
            receivedByName: receipt.markedByName,
            prepay: toPrepayView(prepay, status),
          }
        }

        const skip = await resolveSkipReasonTx(conn, order)
        if (skip) {
          return {
            ok: true,
            received: true,
            receivedAt: receipt.markedAt,
            receivedByName: receipt.markedByName,
            prepay: null,
            skipReason: skip,
          }
        }

        const [snapshotRows] = await conn.query(
          'SELECT * FROM commission_snapshots WHERE orderId = ? LIMIT 1',
          [input.orderId]
        )
        const snapshot = (snapshotRows as CommissionSnapshotRow[])[0]
        const amountCents = Number(snapshot.prepayAmountCents) || 0
        const snapshotId = snapshot.id

        const settlementId = `cs_${randomUUID().replace(/-/g, '')}`
        const idempotencyKey = `prepay:${input.orderId}`
        const productNameSnapshot = [order.productName, order.optionLabel]
          .filter(Boolean)
          .join(' / ')
          .slice(0, 500)

        try {
          await conn.query(
            `INSERT INTO commission_settlements
              (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
               reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
               payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
             VALUES (?, ?, '', ?, 'prepay', ?, ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
            [
              settlementId,
              input.orderId,
              snapshotId,
              amountCents,
              toYuan(amountCents),
              order.userName || '',
              order.userPhone || '',
              order.fundAccount || '',
              productNameSnapshot,
              idempotencyKey,
              input.adminId,
            ]
          )
        } catch (error) {
          if (
            isDuplicateKeyError(error, 'uniq_cs_idempotency') ||
            isDuplicateKeyError(error, 'uniq_cs_order_stage_rev')
          ) {
            const existing = await readPrepayTx(conn, input.orderId)
            if (existing) {
              const actions = await readActionsTx(conn, existing.id)
              return {
                ok: true,
                received: true,
                receivedAt: receipt.markedAt,
                receivedByName: receipt.markedByName,
                prepay: toPrepayView(existing, derivePrepayState(actions)),
              }
            }
          }
          throw error
        }

        return {
          ok: true,
          received: true,
          receivedAt: receipt.markedAt,
          receivedByName: receipt.markedByName,
          prepay: {
            settlementId,
            amountCents,
            status: 'pending',
            idempotencyKey,
            createdAt: toDateTimeString(new Date()),
          },
        }
      }

      // 取消标记
      if (prepay) {
        const actions = await readActionsTx(conn, prepay.id)
        const status = derivePrepayState(actions)
        if (status === 'paid' || status === 'reversed' || status === 'offset') {
          throw new TxAbort('PREPAY_ALREADY_PAID', input.orderId)
        }
        if (status !== 'canceled') {
          await insertOperationTx(conn, {
            settlementId: prepay.id,
            orderId: input.orderId,
            action: 'cancel',
            amountCents: Number(prepay.amountCents) || 0,
            operator: input,
            remark: '取消已收单，作废预付结算',
          })
        }
      }

      await conn.query('DELETE FROM daily_order_receipts WHERE orderId = ?', [input.orderId])

      return {
        ok: true,
        received: false,
        receivedAt: null,
        receivedByName: '',
        prepay: prepay ? toPrepayView(prepay, 'canceled') : null,
      }
    })
  } catch (error) {
    if (error instanceof TxAbort) {
      return { ok: false, reason: error.reason as 'PREPAY_ALREADY_PAID' }
    }
    throw error
  }
}

/**
 * 判断是否可以生成预付：旧批次占用、快照缺失、比例为空的订单都跳过。
 * 返回 null 表示可以继续生成。
 */
async function resolveSkipReasonTx(
  conn: TxConn,
  order: MarkableOrderTxRow
): Promise<PrepaySkipReason | null> {
  if (order.payoutBatchId) return 'ORDER_IN_LEGACY_BATCH'

  const [snapshotRows] = await conn.query(
    'SELECT prepayRatio, prepayAmountCents FROM commission_snapshots WHERE orderId = ? LIMIT 1',
    [order.id]
  )
  const snapshot = (snapshotRows as Array<{
    prepayRatio?: unknown
    prepayAmountCents?: unknown
  }>)[0]
  if (!snapshot) return 'SNAPSHOT_MISSING'

  const ratio = toNumberOrNull(snapshot.prepayRatio)
  const amountCents = Number(snapshot.prepayAmountCents) || 0
  if (ratio === null || ratio <= 0 || amountCents <= 0) return 'PREPAY_DISABLED'
  return null
}

function toTailView(row: CommissionSettlementRow, status: CommissionStageState): TailView {
  return {
    settlementId: row.id,
    amountCents: Number(row.amountCents) || 0,
    status,
    idempotencyKey: row.idempotencyKey,
    createdAt: toDateTimeString(row.createdAt),
  }
}

/**
 * settled 语义：订单只要存在预付/尾款阶段流水，就必须所有阶段都为「已打款」才置为 settled。
 * 无任何阶段流水（旧批次订单 / M2 前历史单）不处理，仍由旧结算流程负责。
 *
 * 调用方必须已锁定订单行，保持「先 orders 后 commission_*」的锁序。
 */
export async function syncOrderSettledTx(conn: TxConn, orderId: string): Promise<boolean> {
  const [settlementRows] = await conn.query(
    `SELECT id, settleStage FROM commission_settlements
     WHERE orderId = ? AND settleStage IN ('prepay', 'tail') AND reversalOfId = ''
     ORDER BY settleStage, id
     FOR UPDATE`,
    [orderId]
  )
  const settlements = settlementRows as Array<{ id: string; settleStage: string }>
  if (settlements.length === 0) return false

  const placeholders = settlements.map(() => '?').join(',')
  const [operationRows] = await conn.query(
    `SELECT settlementId, action FROM commission_settlement_operations
     WHERE settlementId IN (${placeholders})
     ORDER BY createdAt ASC, id ASC`,
    settlements.map((row) => row.id)
  )
  const actionsBySettlement = new Map<string, string[]>()
  for (const row of operationRows as Array<{ settlementId?: string; action?: string }>) {
    if (!row.settlementId || !row.action) continue
    const list = actionsBySettlement.get(row.settlementId) || []
    list.push(row.action)
    actionsBySettlement.set(row.settlementId, list)
  }

  const allPaid = settlements.every(
    (row) => deriveStageState(actionsBySettlement.get(row.id) || []) === 'paid'
  )
  if (!allPaid) return false

  // 批次订单的回写归属：
  // - manager_only 批次的尾款由团队结算单统一支付，打款后必须回写订单 settled；
  // - legacy_team_payout 历史批次仍走逐单「确认到账」，此处不重复处理。
  const [updateResult] = await conn.query(
    `UPDATE orders
     SET status = 'settled', settledAt = COALESCE(settledAt, NOW()), updatedAt = NOW()
     WHERE id = ? AND deleted = 0 AND status NOT IN ('settled', 'rejected', 'merged')
       AND NOT EXISTS (
         SELECT 1 FROM settlement_batches b
         WHERE b.id = orders.payoutBatchId AND b.settleMode = 'legacy_team_payout'
       )`,
    [orderId]
  )
  const affectedRows = Number((updateResult as { affectedRows?: number }).affectedRows) || 0
  if (affectedRows === 0) {
    // 可能已被并发请求置为 settled；只有确认订单确实是 settled 才继续同步佣金
    const [orderRows] = await conn.query('SELECT status FROM orders WHERE id = ? LIMIT 1', [orderId])
    const status = (orderRows as Array<{ status?: string }>)[0]?.status
    if (status !== 'settled') {
      // 待发放订单没能回写，说明回写条件把它拦住了：必须留痕，避免「钱已打、状态没变」静默发生
      if (status === 'pending_payment') {
        logger.warn('[佣金结算] 尾款已打款但订单未回写 settled:', { orderId })
      }
      return false
    }
  }

  await conn.query(
    `UPDATE commissions SET status = 'paid', paidAt = COALESCE(paidAt, NOW())
     WHERE orderId = ? AND status <> 'paid'`,
    [orderId]
  )
  return true
}

/**
 * 确保预付流水存在（审核通过时使用）。
 *
 * - 快照缺失或预付金额为 0：不生成，返回 null；
 * - 已存在且被作废：写 restore 动作恢复为待打款；
 * - 已存在其他状态：直接复用；
 * - 不存在：按快照金额插入预付，幂等键 prepay:{orderId} 兜底。
 */
async function ensurePrepaySettlementTx(
  conn: TxConn,
  order: {
    id: string
    userName?: string | null
    userPhone?: string | null
    fundAccount?: string | null
    productName?: string | null
    optionLabel?: string | null
  },
  snapshot: { id: string; prepayAmountCents?: unknown } | null,
  input: MarkOrderCompletedInput,
  remark: string
): Promise<CommissionSettlementRow | null> {
  const prepayAmountCents = Number(snapshot?.prepayAmountCents) || 0
  if (!snapshot || prepayAmountCents <= 0) return null

  const existing = await readPrepayTx(conn, input.orderId)
  if (existing) {
    const actions = await readActionsTx(conn, existing.id)
    if (derivePrepayState(actions) === 'canceled') {
      await insertOperationTx(conn, {
        settlementId: existing.id,
        orderId: input.orderId,
        action: 'restore',
        amountCents: Number(existing.amountCents) || 0,
        operator: input,
        remark,
      })
    }
    return existing
  }

  const settlementId = `cs_${randomUUID().replace(/-/g, '')}`
  const idempotencyKey = `prepay:${input.orderId}`
  const productNameSnapshot = [order.productName, order.optionLabel]
    .filter((value): value is string => !!value)
    .join(' / ')
    .slice(0, 500)
  try {
    await conn.query(
      `INSERT INTO commission_settlements
        (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
         reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
         payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
       VALUES (?, ?, '', ?, 'prepay', ?, ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
      [
        settlementId,
        input.orderId,
        snapshot.id,
        prepayAmountCents,
        toYuan(prepayAmountCents),
        order.userName || '',
        order.userPhone || '',
        order.fundAccount || '',
        productNameSnapshot,
        idempotencyKey,
        input.adminId,
      ]
    )
  } catch (error) {
    if (
      !isDuplicateKeyError(error, 'uniq_cs_idempotency') &&
      !isDuplicateKeyError(error, 'uniq_cs_order_stage_rev')
    ) {
      throw error
    }
  }
  return readPrepayTx(conn, input.orderId)
}

/**
 * 管理员确认订单完成（单事务）：
 * 1. 写入 orders.completedAt，作为尾款触发基准；
 * 2. 按快照生成一条 tail 结算流水（幂等键 tail:{orderId}）；
 * 3. 若预付/尾款都已打款（如 100% 预付），立即把订单置为 settled。
 *
 * 关键守卫：快照存在预付金额时，预付流水必须存在且未被作废；
 * 审核通过触发的场景会先自动补建/恢复预付，避免尾款只覆盖剩余部分。
 */
export async function completeOrderTx(
  conn: TxConn,
  input: MarkOrderCompletedInput
): Promise<MarkOrderCompletedResult> {
    const [orderRows] = await conn.query(
      `SELECT id, payoutBatchId, status, completedAt, userName, userPhone, fundAccount, productName, optionLabel
       FROM orders
       WHERE id = ? AND deleted = 0 AND status <> 'merged'
       LIMIT 1 FOR UPDATE`,
      [input.orderId]
    )
    const order = (orderRows as Array<{
      id: string
      payoutBatchId?: string | null
      status?: string
      completedAt?: unknown
      userName?: string | null
      userPhone?: string | null
      fundAccount?: string | null
      productName?: string | null
      optionLabel?: string | null
    }>)[0]
    if (!order) return { ok: false, reason: 'ORDER_NOT_COMPLETABLE' } as const
    if (order.status === 'rejected') return { ok: false, reason: 'ORDER_REJECTED' } as const

    // 幂等：已确认完成，直接回读当前尾款与结算状态
    if (order.completedAt) {
      const tail = await readStageSettlementTx(conn, input.orderId, 'tail')
      const actions = tail ? await readActionsTx(conn, tail.id) : []
      const settled = await syncOrderSettledTx(conn, input.orderId)
      return {
        ok: true,
        completedAt: toDateTimeString(order.completedAt),
        tail: tail ? toTailView(tail, deriveStageState(actions)) : null,
        settled,
      } as const
    }

    if (order.status === 'settled') return { ok: false, reason: 'ORDER_ALREADY_SETTLED' } as const

    // 先完成所有可能失败的校验，再写 completedAt，避免守卫失败时误提交
    let skipReason: TailSkipReason | null =
      order.payoutBatchId ? 'ORDER_IN_LEGACY_BATCH' : null
    let snapshot: { id: string; prepayAmountCents?: unknown; tailAmountCents?: unknown } | null = null

    if (!skipReason) {
      const [snapshotRows] = await conn.query(
        'SELECT id, prepayAmountCents, tailAmountCents FROM commission_snapshots WHERE orderId = ? LIMIT 1',
        [input.orderId]
      )
      snapshot = (snapshotRows as Array<{ id: string; prepayAmountCents?: unknown; tailAmountCents?: unknown }>)[0] || null
      if (!snapshot) {
        skipReason = 'SNAPSHOT_MISSING'
      } else {
        const prepayAmountCents = Number(
          (snapshotRows as Array<{ prepayAmountCents?: unknown }>)[0]?.prepayAmountCents
        ) || 0
        if (prepayAmountCents > 0) {
          // 审核通过时允许自动补建/恢复预付，避免经理端审核被收单标记阻塞
          const prepay = await ensurePrepaySettlementTx(
            conn,
            order,
            snapshot,
            input,
            '订单审核通过，补生成预付结算'
          )
          if (!prepay) return { ok: false, reason: 'PREPAY_NOT_GENERATED' } as const
        }
      }
    }

    await conn.query(
      'UPDATE orders SET completedAt = COALESCE(completedAt, NOW()), updatedAt = NOW() WHERE id = ?',
      [input.orderId]
    )
    const [completedRows] = await conn.query(
      'SELECT completedAt FROM orders WHERE id = ? LIMIT 1',
      [input.orderId]
    )
    const completedAt = toDateTimeString(
      (completedRows as Array<{ completedAt?: unknown }>)[0]?.completedAt
    )

    if (skipReason) {
      return { ok: true, completedAt, tail: null, skipReason, settled: false } as const
    }

    const tailAmountCents = Number(snapshot?.tailAmountCents) || 0
    if (tailAmountCents <= 0) {
      const settled = await syncOrderSettledTx(conn, input.orderId)
      return { ok: true, completedAt, tail: null, skipReason: 'TAIL_DISABLED', settled } as const
    }

    let tail = await readStageSettlementTx(conn, input.orderId, 'tail')
    if (!tail) {
      const settlementId = `cs_${randomUUID().replace(/-/g, '')}`
      const idempotencyKey = `tail:${input.orderId}`
      const productNameSnapshot = [order.productName, order.optionLabel]
        .filter((value): value is string => !!value)
        .join(' / ')
        .slice(0, 500)
      try {
        await conn.query(
          `INSERT INTO commission_settlements
            (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
             reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
             payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
           VALUES (?, ?, '', ?, 'tail', ?, ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
          [
            settlementId,
            input.orderId,
            snapshot?.id || '',
            tailAmountCents,
            toYuan(tailAmountCents),
            order.userName || '',
            order.userPhone || '',
            order.fundAccount || '',
            productNameSnapshot,
            idempotencyKey,
            input.adminId,
          ]
        )
      } catch (error) {
        if (
          isDuplicateKeyError(error, 'uniq_cs_idempotency') ||
          isDuplicateKeyError(error, 'uniq_cs_order_stage_rev')
        ) {
          tail = await readStageSettlementTx(conn, input.orderId, 'tail')
          if (!tail) throw error
        } else {
          throw error
        }
      }
      if (!tail) tail = await readStageSettlementTx(conn, input.orderId, 'tail')
    }

    const actions = tail ? await readActionsTx(conn, tail.id) : []
    const settled = await syncOrderSettledTx(conn, input.orderId)
    return {
      ok: true,
      completedAt,
      tail: tail ? toTailView(tail, deriveStageState(actions)) : null,
      settled,
    } as const
}

/** 兼容旧调用：独立事务执行确认完成 */
export async function markOrderCompletedTx(
  input: MarkOrderCompletedInput
): Promise<MarkOrderCompletedResult> {
  return withTransaction((conn) => completeOrderTx(conn, input))
}

/**
 * 审核驳回触发的结算处理（单事务，挂载在审核事务内）：
 * - 待打款尾款直接作废；已打款尾款金额并入应退款；
 * - 待打款预付直接作废（未出款无需退）；已打款预付金额计入应退款；
 * - 已冲正/已抵扣/已作废的流水不再重复处理；
 * - 旧批次订单保持原流程，不生成尾款/退款任务。
 *
 * 幂等：同一订单只保留一条应退款任务（orderId 唯一），重复调用直接回读。
 */
export async function rejectOrderSettlementTx(
  conn: TxConn,
  input: RejectOrderSettlementInput
): Promise<RejectOrderSettlementResult> {
  const [orderRows] = await conn.query(
    `SELECT id, payoutBatchId FROM orders
     WHERE id = ? AND deleted = 0 AND status <> 'merged'
     LIMIT 1 FOR UPDATE`,
    [input.orderId]
  )
  const order = (orderRows as Array<{ id: string; payoutBatchId?: string | null }>)[0]
  if (!order) return { ok: false, reason: 'ORDER_NOT_FOUND' }
  if (order.payoutBatchId) return { ok: false, reason: 'ORDER_IN_LEGACY_BATCH' }

  const remark = `订单审核驳回：${input.reason || '未填写原因'}`
  let canceledTail = false
  let paidTailCents = 0
  const tail = await readStageSettlementTx(conn, input.orderId, 'tail')
  if (tail) {
    const actions = await readActionsTx(conn, tail.id)
    const state = deriveStageState(actions)
    if (state === 'pending') {
      await insertOperationTx(conn, {
        settlementId: tail.id,
        orderId: input.orderId,
        action: 'cancel',
        amountCents: Number(tail.amountCents) || 0,
        operator: input,
        remark,
      })
      canceledTail = true
    } else if (state === 'paid') {
      paidTailCents = Number(tail.amountCents) || 0
    }
  }

  let canceledPrepay = false
  let paidPrepayCents = 0
  const prepay = await readPrepayTx(conn, input.orderId)
  if (prepay) {
    const actions = await readActionsTx(conn, prepay.id)
    const state = derivePrepayState(actions)
    if (state === 'pending') {
      await insertOperationTx(conn, {
        settlementId: prepay.id,
        orderId: input.orderId,
        action: 'cancel',
        amountCents: Number(prepay.amountCents) || 0,
        operator: input,
        remark,
      })
      canceledPrepay = true
    } else if (state === 'paid') {
      paidPrepayCents = Number(prepay.amountCents) || 0
    }
  }

  const refundAmountCents = paidPrepayCents + paidTailCents
  if (refundAmountCents <= 0) {
    return { ok: true, refundTask: null, canceledTail, canceledPrepay, refundAmountCents: 0 }
  }

  const existing = await readPrepayRefundTaskByOrderIdTx(conn, input.orderId)
  if (existing) {
    return { ok: true, refundTask: existing, canceledTail, canceledPrepay, refundAmountCents }
  }

  const reason = paidTailCents > 0
    ? `${input.reason || '审核驳回'}（含已打款尾款 ${(paidTailCents / 100).toFixed(2)} 元）`
    : input.reason || '审核驳回'
  const taskId = `prt_${randomUUID().replace(/-/g, '')}`
  try {
    await conn.query(
      `INSERT INTO prepay_refund_tasks
        (id, orderId, settlementId, amountCents, status, reason, source, refundId, refundNo,
         handledBy, handledAt, createdBy, createdAt)
       VALUES (?, ?, ?, ?, 'pending', ?, 'review_reject', '', '', '', NULL, ?, NOW())`,
      [taskId, input.orderId, prepay?.id || '', refundAmountCents, reason.slice(0, 500), input.adminId]
    )
  } catch (error) {
    if (!isDuplicateKeyError(error, 'uniq_prt_order')) throw error
  }

  const task = await readPrepayRefundTaskByOrderIdTx(conn, input.orderId)
  return {
    ok: true,
    refundTask: task,
    canceledTail,
    canceledPrepay,
    refundAmountCents,
  }
}

async function readPrepayRefundTaskByOrderIdTx(
  conn: TxConn,
  orderId: string
): Promise<PrepayRefundTaskRow | null> {
  const [rows] = await conn.query(
    'SELECT * FROM prepay_refund_tasks WHERE orderId = ? LIMIT 1 FOR UPDATE',
    [orderId]
  )
  return ((rows as PrepayRefundTaskRow[])[0] as PrepayRefundTaskRow | undefined) || null
}

/** 管理端预付款退款任务列表（联表带出收款人与产品快照） */
export async function readPrepayRefundTasks(
  filters: PrepayRefundTaskFilters
): Promise<PrepayRefundTaskListResult> {
  const where: string[] = ['1 = 1']
  const params: unknown[] = []
  if (filters.status) {
    where.push('t.status = ?')
    params.push(filters.status)
  }
  if (filters.keyword) {
    // 关键词按字面量包含匹配：likeContains 转义 % / _ / !，配合 ESCAPE '!' 使用，
    // 否则用户输入的 % 会变成通配符、把筛选条件放大成全表扫描（与订单/核销列表口径一致）
    where.push(
      "(t.orderId LIKE ? ESCAPE '!' OR o.userName LIKE ? ESCAPE '!' OR o.userPhone LIKE ? ESCAPE '!' OR o.productName LIKE ? ESCAPE '!')"
    )
    const like = likeContains(filters.keyword)
    params.push(like, like, like, like)
  }
  const whereSql = where.join(' AND ')
  const totalRows = (await query(
    `SELECT COUNT(*) AS total FROM prepay_refund_tasks t
     LEFT JOIN orders o ON o.id = t.orderId
     WHERE ${whereSql}`,
    params
  )) as Array<{ total: number | string }>
  const total = Number(totalRows[0]?.total) || 0

  const offset = (filters.page - 1) * filters.pageSize
  const list = (await query(
    `SELECT t.*, o.userName AS payeeName, o.userPhone AS payeePhone,
            o.fundAccount AS payeeAccount, o.productName
     FROM prepay_refund_tasks t
     LEFT JOIN orders o ON o.id = t.orderId
     WHERE ${whereSql}
     ORDER BY t.createdAt DESC, t.id DESC
     LIMIT ? OFFSET ?`,
    [...params, filters.pageSize, offset]
  )) as PrepayRefundTaskListItem[]

  return {
    list,
    total,
    page: filters.page,
    pageSize: filters.pageSize,
  }
}

/**
 * 核销预付款应退款：登记退款事实（order_refunds）并把任务置为已退款。
 * 同一事务内完成，退款单号重复或任务已核销时返回明确原因。
 */
export async function registerPrepayRefundTx(
  input: RegisterPrepayRefundInput
): Promise<RegisterPrepayRefundResult> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM prepay_refund_tasks WHERE id = ? LIMIT 1 FOR UPDATE',
      [input.taskId]
    )
    const task = (rows as PrepayRefundTaskRow[])[0]
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' }
    if (task.status === 'refunded') return { ok: false, reason: 'ALREADY_REFUNDED' }
    if (task.status === 'offset') return { ok: false, reason: 'ALREADY_OFFSET' }

    const refundId = `orf_${randomUUID().replace(/-/g, '')}`
    try {
      await conn.query(
        `INSERT INTO order_refunds
          (id, orderId, refundNo, amountCents, refundedAt, source, remark, createdBy, createdAt)
         VALUES (?, ?, ?, ?, ?, 'review_reject', ?, ?, NOW())`,
        [
          refundId,
          task.orderId,
          input.refundNo,
          Number(task.amountCents) || 0,
          input.refundedAt,
          input.remark,
          input.adminId,
        ]
      )
    } catch (error) {
      if (isDuplicateKeyError(error, 'uniq_order_refunds_no')) {
        return { ok: false, reason: 'REFUND_NO_EXISTS' }
      }
      throw error
    }

    await conn.query(
      `UPDATE prepay_refund_tasks
       SET status = 'refunded', refundId = ?, refundNo = ?, handledBy = ?, handledAt = NOW()
       WHERE id = ? AND status = 'pending'`,
      [refundId, input.refundNo, input.adminName, input.taskId]
    )

    return { ok: true, task: { ...task, status: 'refunded', refundId, refundNo: input.refundNo }, refundId }
  })
}

/**
 * 批量读取订单佣金阶段摘要（预付/尾款/是否已结算），用于列表展示。
 * 两条查询覆盖任意订单数，避免逐单 N+1。
 */
export async function readCommissionSummariesByOrderIds(
  orderIds: string[]
): Promise<Map<string, OrderCommissionSummary>> {
  const ids = [...new Set(orderIds.filter(Boolean))]
  const summaries = new Map<string, OrderCommissionSummary>()
  if (ids.length === 0) return summaries

  for (const id of ids) summaries.set(id, { prepay: null, tail: null, settled: false, prepayRatio: null })

  const placeholders = ids.map(() => '?').join(',')

  // 预付比例取订单下单时固化的快照，不使用产品当前配置
  const snapshots = (await query(
    `SELECT orderId, prepayRatio FROM commission_snapshots WHERE orderId IN (${placeholders})`,
    ids
  )) as Array<{ orderId: string; prepayRatio: number | string | null }>
  for (const snapshot of snapshots) {
    const summary = summaries.get(snapshot.orderId)
    if (!summary) continue
    summary.prepayRatio =
      snapshot.prepayRatio === null || snapshot.prepayRatio === undefined
        ? null
        : Number(snapshot.prepayRatio)
  }

  const settlements = (await query(
    `SELECT * FROM commission_settlements
     WHERE orderId IN (${placeholders}) AND settleStage IN ('prepay', 'tail') AND reversalOfId = ''
     ORDER BY createdAt ASC, id ASC`,
    ids
  )) as CommissionSettlementRow[]
  if (settlements.length === 0) return summaries

  const operations = await readCommissionOperationsBySettlementIds(
    settlements.map((row) => row.id)
  )
  const actionsBySettlement = new Map<string, string[]>()
  for (const operation of operations) {
    const list = actionsBySettlement.get(operation.settlementId) || []
    list.push(operation.action)
    actionsBySettlement.set(operation.settlementId, list)
  }

  for (const row of settlements) {
    const summary = summaries.get(row.orderId) || {
      prepay: null,
      tail: null,
      settled: false,
      prepayRatio: null,
    }
    const stage: OrderCommissionStage = {
      settlementId: row.id,
      amountCents: Number(row.amountCents) || 0,
      status: deriveStageState(actionsBySettlement.get(row.id) || []),
    }
    if (row.settleStage === 'prepay') summary.prepay = stage
    else if (row.settleStage === 'tail') summary.tail = stage
    summaries.set(row.orderId, summary)
  }

  for (const summary of summaries.values()) {
    const stages = [summary.prepay, summary.tail].filter(
      (stage): stage is OrderCommissionStage => !!stage
    )
    summary.settled = stages.length > 0 && stages.every((stage) => stage.status === 'paid')
  }

  return summaries
}

// ============ M4：后台核销（列表 / 详情 / 标记已打款 / 取消恢复 / 凭证） ============

export interface CommissionSettlementListFilters {
  /** prepay / tail，空表示全部 */
  stage?: string
  /** pending / paid / canceled / reversed / offset，空表示全部 */
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page: number
  pageSize: number
}

export interface CommissionSettlementListItemData {
  settlementId: string
  orderId: string
  settleStage: 'prepay' | 'tail'
  amountCents: number
  status: CommissionStageState
  productNameSnapshot: string
  payeeNameSnapshot: string
  payeePhoneSnapshot: string
  payeeAccountSnapshot: string
  orderStatus: string
  orderCompletedAt: string
  createdAt: string
  paidAt: string
  paidByName: string
  voucherCount: number
}

export interface CommissionSettlementListResult {
  list: CommissionSettlementListItemData[]
  total: number
  page: number
  pageSize: number
}

/** 净额报表筛选：不含 status，报表需要同时统计各状态金额 */
export interface CommissionSettlementReportFilters {
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
}

export interface CommissionSettlementReportBucketData {
  stage: 'all' | 'prepay' | 'tail'
  settlementCount: number
  totalAmountCents: number
  paidAmountCents: number
  pendingAmountCents: number
  canceledAmountCents: number
  reversedAmountCents: number
  offsetAmountCents: number
  netPaidAmountCents: number
}

export interface CommissionSettlementReportData {
  summary: CommissionSettlementReportBucketData
  byStage: CommissionSettlementReportBucketData[]
  refunds: { count: number; amountCents: number }
}

export interface CommissionVoucherRow {
  id: string
  settlementId: string
  orderId: string
  fileUrl: string
  storageKey: string
  fileHash: string
  fileName: string
  mime: string
  size: number | string
  uploadedBy: string
  uploadedAt: string | Date | null
}

export interface CommissionSettlementOrderRow {
  id: string
  status: string
  completedAt: string | Date | null
  createdAt: string | Date | null
  userName: string | null
  userPhone: string | null
  fundAccount: string | null
  productName: string | null
  optionLabel: string | null
  managerId: string | null
  teamName: string | null
}

export interface OrderRefundRow {
  id: string
  orderId: string
  refundNo: string
  amountCents: number | string
  refundedAt: string | Date | null
  source: string
  remark: string
  createdBy: string
  createdAt: string | Date | null
}

export interface CommissionSettlementDetailData {
  settlement: CommissionSettlementRow
  status: CommissionStageState
  paidAt: string
  paidByName: string
  order: CommissionSettlementOrderRow | null
  snapshot: CommissionSnapshotRow | null
  operations: CommissionOperationRow[]
  vouchers: CommissionVoucherRow[]
  reversals: CommissionSettlementRow[]
  refunds: OrderRefundRow[]
}

export interface InsertCommissionVoucherInput {
  settlementId: string
  orderId: string
  storageKey: string
  fileHash: string
  fileName: string
  mime: string
  size: number
  uploadedBy: string
}

export interface MarkSettlementPaidInput extends SettlementOperatorFields {
  settlementId: string
  voucherId: string
  remark: string
}

export type MarkSettlementPaidResult =
  | {
      ok: true
      settlementId: string
      orderId: string
      settleStage: 'prepay' | 'tail'
      status: 'paid'
      paidAt: string
      settled: boolean
    }
  | {
      ok: false
      reason:
        | 'SETTLEMENT_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'NOT_PAYABLE_STAGE'
        | 'ALREADY_PAID'
        | 'SETTLEMENT_CANCELED'
        | 'SETTLEMENT_REVERSED'
        | 'SETTLEMENT_OFFSET'
        | 'VOUCHER_NOT_FOUND'
        | 'ORDER_IN_TEAM_SETTLEMENT'
        | 'BATCH_MISSING'
        | 'BATCH_NOT_REVIEWED'
        | 'BATCH_FUNDING_NOT_CONFIRMED'
      /** 尾款双重前置拦截时的定位信息（§12.7） */
      batchId?: string
      batchNo?: string
      missingConditions?: Array<'REVIEW' | 'FUNDING'>
    }

export interface SettlementStageActionInput extends SettlementOperatorFields {
  settlementId: string
  remark: string
}

export type SettlementStageActionResult =
  | {
      ok: true
      settlementId: string
      orderId: string
      status: 'pending' | 'canceled'
      changed: boolean
    }
  | {
      ok: false
      reason:
        | 'SETTLEMENT_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'NOT_PAYABLE_STAGE'
        | 'ALREADY_PAID'
        | 'SETTLEMENT_REVERSED'
        | 'SETTLEMENT_OFFSET'
        | 'ONLY_PREPAY'
        | 'ORDER_COMPLETED'
    }

function toSettlementListItem(
  row: Record<string, unknown>,
  actions: string[],
  paidOperation: CommissionOperationRow | undefined,
  voucherCount: number
): CommissionSettlementListItemData {
  const status = deriveStageState(actions)
  return {
    settlementId: String(row.id || ''),
    orderId: String(row.orderId || ''),
    settleStage: String(row.settleStage) === 'tail' ? 'tail' : 'prepay',
    amountCents: Number(row.amountCents) || 0,
    status,
    productNameSnapshot: String(row.productNameSnapshot || ''),
    payeeNameSnapshot: String(row.payeeNameSnapshot || ''),
    payeePhoneSnapshot: String(row.payeePhoneSnapshot || ''),
    payeeAccountSnapshot: String(row.payeeAccountSnapshot || ''),
    orderStatus: String(row.orderStatus || ''),
    orderCompletedAt: toDateTimeString(row.orderCompletedAt),
    createdAt: toDateTimeString(row.createdAt),
    paidAt: toDateTimeString(row.paidAt),
    paidByName: status === 'paid' ? paidOperation?.operatorName || '' : '',
    voucherCount,
  }
}

function groupOperations(operations: CommissionOperationRow[]): Map<string, CommissionOperationRow[]> {
  const map = new Map<string, CommissionOperationRow[]>()
  for (const operation of operations) {
    const list = map.get(operation.settlementId) || []
    list.push(operation)
    map.set(operation.settlementId, list)
  }
  return map
}

/** 批量读取结算单凭证（核销列表展示凭证数量、详情展示列表） */
export async function readCommissionVouchersBySettlementIds(
  settlementIds: string[]
): Promise<CommissionVoucherRow[]> {
  const ids = [...new Set(settlementIds.filter(Boolean))]
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  return (await query(
    `SELECT * FROM commission_settlement_vouchers
     WHERE settlementId IN (${placeholders})
     ORDER BY uploadedAt ASC, id ASC`,
    ids
  )) as CommissionVoucherRow[]
}

/**
 * 核销基础筛选（阶段/关键词/日期）：列表与净额报表共用，保证两处口径一致。
 * 只锁定预付/尾款正数流水，冲正行（reversal）不计入。
 */
function buildSettlementBaseWhere(
  filters: { stage?: string; keyword?: string; startDate?: string; endDate?: string },
  alias = 'cs'
): { where: string[]; params: unknown[] } {
  const where: string[] = [
    `${alias}.reversalOfId = ''`,
    `${alias}.settleStage IN ('prepay', 'tail')`,
  ]
  const params: unknown[] = []

  if (filters.stage === 'prepay' || filters.stage === 'tail') {
    where.push(`${alias}.settleStage = ?`)
    params.push(filters.stage)
  }

  const keyword = (filters.keyword || '').trim()
  if (keyword) {
    // 同订单列表：关键词按字面量包含匹配，% / _ / ! 由 likeContains 转义后配合 ESCAPE '!' 使用
    where.push(
      `(${alias}.orderId LIKE ? ESCAPE '!' OR ${alias}.payeeNameSnapshot LIKE ? ESCAPE '!' OR ${alias}.payeePhoneSnapshot LIKE ? ESCAPE '!' OR ${alias}.productNameSnapshot LIKE ? ESCAPE '!')`
    )
    const like = likeContains(keyword)
    params.push(like, like, like, like)
  }
  if (filters.startDate) {
    where.push(`${alias}.createdAt >= ?`)
    params.push(`${filters.startDate} 00:00:00`)
  }
  if (filters.endDate) {
    where.push(`${alias}.createdAt <= ?`)
    params.push(`${filters.endDate} 23:59:59`)
  }

  return { where, params }
}

/**
 * 核销列表：只返回预付/尾款正数流水，冲正行留给退款冲正页面。
 * 状态由动作流水推导，状态筛选在 SQL 内完成，保证分页 total 准确。
 */
export async function listCommissionSettlements(
  filters: CommissionSettlementListFilters
): Promise<CommissionSettlementListResult> {
  const { where, params } = buildSettlementBaseWhere(filters)

  // 统一口径：状态只看最后一笔动作（与 deriveStageState / paidAt 一致）
  const lastAction =
    "(SELECT op.action FROM commission_settlement_operations op WHERE op.settlementId = cs.id ORDER BY op.createdAt DESC, op.id DESC LIMIT 1)"

  if (filters.status === 'reversed') {
    where.push(`${lastAction} = 'reverse'`)
  } else if (filters.status === 'offset') {
    where.push(`${lastAction} = 'offset'`)
  } else if (filters.status === 'paid') {
    where.push(`${lastAction} = 'mark_paid'`)
  } else if (filters.status === 'canceled') {
    where.push(`${lastAction} = 'cancel'`)
  } else if (filters.status === 'pending') {
    where.push(`(${lastAction} IS NULL OR ${lastAction} = 'restore')`)
  }

  const whereSql = where.join(' AND ')
  const countRows = (await query(
    `SELECT COUNT(*) AS total FROM commission_settlements cs WHERE ${whereSql}`,
    params
  )) as Array<{ total?: number | string }>
  const total = Number(countRows[0]?.total) || 0

  const offset = (filters.page - 1) * filters.pageSize
  const rows = (await query(
    `SELECT cs.id, cs.orderId, cs.settleStage, cs.amountCents, cs.productNameSnapshot,
            cs.payeeNameSnapshot, cs.payeePhoneSnapshot, cs.payeeAccountSnapshot, cs.createdAt,
            cs.paidAt, o.status AS orderStatus, o.completedAt AS orderCompletedAt
     FROM commission_settlements cs
     LEFT JOIN orders o ON o.id = cs.orderId
     WHERE ${whereSql}
     ORDER BY cs.createdAt DESC, cs.id DESC
     LIMIT ? OFFSET ?`,
    [...params, filters.pageSize, offset]
  )) as Array<Record<string, unknown>>

  const settlementIds = rows.map((row) => String(row.id || ''))
  const [operations, vouchers] = await Promise.all([
    readCommissionOperationsBySettlementIds(settlementIds),
    readCommissionVouchersBySettlementIds(settlementIds),
  ])
  const operationsBySettlement = groupOperations(operations)
  const voucherCountBySettlement = new Map<string, number>()
  for (const voucher of vouchers) {
    voucherCountBySettlement.set(
      voucher.settlementId,
      (voucherCountBySettlement.get(voucher.settlementId) || 0) + 1
    )
  }

  const list = rows.map((row) => {
    const settlementId = String(row.id || '')
    const rowOperations = operationsBySettlement.get(settlementId) || []
    return toSettlementListItem(
      row,
      rowOperations.map((operation) => operation.action),
      rowOperations.find((operation) => operation.action === 'mark_paid'),
      voucherCountBySettlement.get(settlementId) || 0
    )
  })

  return { list, total, page: filters.page, pageSize: filters.pageSize }
}

function createReportBucket(stage: 'all' | 'prepay' | 'tail'): CommissionSettlementReportBucketData {
  return {
    stage,
    settlementCount: 0,
    totalAmountCents: 0,
    paidAmountCents: 0,
    pendingAmountCents: 0,
    canceledAmountCents: 0,
    reversedAmountCents: 0,
    offsetAmountCents: 0,
    netPaidAmountCents: 0,
  }
}

function applyReportAmount(bucket: CommissionSettlementReportBucketData, status: CommissionStageState, amountCents: number): void {
  bucket.settlementCount += 1
  bucket.totalAmountCents += amountCents
  if (status === 'paid') bucket.paidAmountCents += amountCents
  else if (status === 'pending') bucket.pendingAmountCents += amountCents
  else if (status === 'canceled') bucket.canceledAmountCents += amountCents
  else if (status === 'reversed') bucket.reversedAmountCents += amountCents
  else if (status === 'offset') bucket.offsetAmountCents += amountCents
}

/**
 * 佣金结算净额报表（M6）。
 * 以正数预付/尾款流水为口径，按动作流水推导状态后汇总金额；
 * 净支付 = 已打款 - 已冲正 - 已抵扣；退款登记为独立口径（客户实际退款）。
 */
export async function readCommissionSettlementReport(
  filters: CommissionSettlementReportFilters
): Promise<CommissionSettlementReportData> {
  const { where, params } = buildSettlementBaseWhere(filters)
  const whereSql = where.join(' AND ')

  const rows = (await query(
    `SELECT cs.id, cs.settleStage, cs.amountCents,
            (SELECT op.action FROM commission_settlement_operations op
              WHERE op.settlementId = cs.id
              ORDER BY op.createdAt DESC, op.id DESC LIMIT 1) AS lastAction
     FROM commission_settlements cs
     WHERE ${whereSql}`,
    params
  )) as Array<Record<string, unknown>>

  const summary = createReportBucket('all')
  const stageBuckets = new Map<'prepay' | 'tail', CommissionSettlementReportBucketData>()
  const stages: Array<'prepay' | 'tail'> =
    filters.stage === 'prepay' || filters.stage === 'tail' ? [filters.stage] : ['prepay', 'tail']
  for (const stage of stages) {
    stageBuckets.set(stage, createReportBucket(stage))
  }

  for (const row of rows) {
    const stage: 'prepay' | 'tail' = row.settleStage === 'tail' ? 'tail' : 'prepay'
    const amountCents = Number(row.amountCents) || 0

    // 统一口径：只看最后一笔动作，避免报表与列表/详情口径漂移
    const lastAction = row.lastAction ? String(row.lastAction) : ''
    const status = deriveStageState(lastAction ? [lastAction] : [])

    applyReportAmount(summary, status, amountCents)
    const bucket = stageBuckets.get(stage)
    if (bucket) applyReportAmount(bucket, status, amountCents)
  }

  const finalize = (bucket: CommissionSettlementReportBucketData): CommissionSettlementReportBucketData => ({
    ...bucket,
    netPaidAmountCents: bucket.paidAmountCents - bucket.reversedAmountCents - bucket.offsetAmountCents,
  })

  // 退款登记按本次筛选命中的订单范围统计，避免与佣金冲正金额混为一个口径
  const refundRows = (await query(
    `SELECT COUNT(*) AS refundCount, COALESCE(SUM(r.amountCents), 0) AS refundAmountCents
     FROM order_refunds r
     WHERE EXISTS (
       SELECT 1 FROM commission_settlements cs
       WHERE cs.orderId = r.orderId AND ${whereSql}
     )`,
    params
  )) as Array<Record<string, unknown>>

  return {
    summary: finalize(summary),
    byStage: stages.map((stage) => finalize(stageBuckets.get(stage) as CommissionSettlementReportBucketData)),
    refunds: {
      count: Number(refundRows[0]?.refundCount) || 0,
      amountCents: Number(refundRows[0]?.refundAmountCents) || 0,
    },
  }
}

/** 核销详情：结算单、订单快照、动作轨迹与凭证一次取齐 */
export async function readCommissionSettlementDetailData(
  settlementId: string
): Promise<CommissionSettlementDetailData | null> {
  const settlement = await queryOne<CommissionSettlementRow>(
    'SELECT * FROM commission_settlements WHERE id = ? LIMIT 1',
    [settlementId]
  )
  if (!settlement) return null

  const [order, snapshot, operations, vouchers, reversals, refunds] = await Promise.all([
    queryOne<CommissionSettlementOrderRow>(
      `SELECT id, status, completedAt, createdAt, userName, userPhone, fundAccount,
              productName, optionLabel, managerId, teamName
       FROM orders WHERE id = ? LIMIT 1`,
      [settlement.orderId]
    ),
    queryOne<CommissionSnapshotRow>(
      'SELECT * FROM commission_snapshots WHERE orderId = ? LIMIT 1',
      [settlement.orderId]
    ),
    readCommissionOperationsBySettlementIds([settlementId]),
    readCommissionVouchersBySettlementIds([settlementId]),
    query(
      `SELECT * FROM commission_settlements
       WHERE reversalOfId = ? ORDER BY createdAt ASC, id ASC`,
      [settlementId]
    ) as Promise<CommissionSettlementRow[]>,
    query(
      'SELECT * FROM order_refunds WHERE orderId = ? ORDER BY refundedAt DESC, id DESC',
      [settlement.orderId]
    ) as Promise<OrderRefundRow[]>,
  ])

  const actions = operations.map((operation) => operation.action)
  const paidOperation = operations.find((operation) => operation.action === 'mark_paid')
  return {
    settlement,
    status: deriveStageState(actions),
    paidAt: toDateTimeString(settlement.paidAt),
    paidByName: settlement.paidAt ? paidOperation?.operatorName || '' : '',
    order,
    snapshot,
    operations,
    vouchers,
    reversals,
    refunds,
  }
}

/** 凭证落库；同一结算单重复上传同一文件时复用已有记录 */
export async function insertCommissionVoucher(
  input: InsertCommissionVoucherInput
): Promise<{ voucher: CommissionVoucherRow; reused: boolean }> {
  const id = `csv_${randomUUID().replace(/-/g, '')}`
  const fileUrl = `/admin/commissions/vouchers/${encodeURIComponent(id)}/download`
  try {
    await query(
      `INSERT INTO commission_settlement_vouchers
        (id, settlementId, orderId, fileUrl, storageKey, fileHash, fileName, mime, size, uploadedBy, uploadedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        input.settlementId,
        input.orderId,
        fileUrl,
        input.storageKey,
        input.fileHash,
        input.fileName,
        input.mime,
        input.size,
        input.uploadedBy,
      ]
    )
  } catch (error) {
    if (isDuplicateKeyError(error, 'uniq_csvoucher_dedupe')) {
      const existing = await queryOne<CommissionVoucherRow>(
        'SELECT * FROM commission_settlement_vouchers WHERE settlementId = ? AND fileHash = ? LIMIT 1',
        [input.settlementId, input.fileHash]
      )
      if (existing) return { voucher: existing, reused: true }
    }
    throw error
  }

  return {
    voucher: {
      id,
      settlementId: input.settlementId,
      orderId: input.orderId,
      fileUrl,
      storageKey: input.storageKey,
      fileHash: input.fileHash,
      fileName: input.fileName,
      mime: input.mime,
      size: input.size,
      uploadedBy: input.uploadedBy,
      uploadedAt: toDateTimeString(new Date()),
    },
    reused: false,
  }
}

export async function readCommissionVoucherById(id: string): Promise<CommissionVoucherRow | null> {
  return queryOne<CommissionVoucherRow>(
    'SELECT * FROM commission_settlement_vouchers WHERE id = ? LIMIT 1',
    [id]
  )
}

/**
 * 锁定结算单及其订单，保持「先 orders 后 commission_*」的全局锁序。
 * 只允许正数预付/尾款流水，冲正行由退款冲正流程处理。
 */
async function lockStageSettlementTx(
  conn: TxConn,
  settlementId: string
): Promise<
  | {
      ok: true
      settlement: CommissionSettlementRow
      actions: string[]
      orderCompletedAt: string
    }
  | { ok: false; reason: 'SETTLEMENT_NOT_FOUND' | 'ORDER_NOT_PAYABLE' | 'NOT_PAYABLE_STAGE' }
> {
  const [locatorRows] = await conn.query(
    'SELECT orderId FROM commission_settlements WHERE id = ? LIMIT 1',
    [settlementId]
  )
  const locator = (locatorRows as Array<{ orderId?: string }>)[0]
  if (!locator?.orderId) return { ok: false, reason: 'SETTLEMENT_NOT_FOUND' }

  const [orderRows] = await conn.query(
    'SELECT id, completedAt FROM orders WHERE id = ? AND deleted = 0 LIMIT 1 FOR UPDATE',
    [locator.orderId]
  )
  const order = (orderRows as Array<{ id?: string; completedAt?: unknown }>)[0]
  if (!order?.id) {
    return { ok: false, reason: 'ORDER_NOT_PAYABLE' }
  }

  const [settlementRows] = await conn.query(
    'SELECT * FROM commission_settlements WHERE id = ? LIMIT 1 FOR UPDATE',
    [settlementId]
  )
  const settlement = (settlementRows as CommissionSettlementRow[])[0]
  if (
    !settlement ||
    settlement.reversalOfId ||
    (settlement.settleStage !== 'prepay' && settlement.settleStage !== 'tail')
  ) {
    return { ok: false, reason: 'NOT_PAYABLE_STAGE' }
  }

  return {
    ok: true,
    settlement,
    actions: await readActionsTx(conn, settlementId),
    orderCompletedAt: toDateTimeString(order.completedAt),
  }
}

/** 已锁定结算单的打款执行体：单条核销与当日团队批量打款共用同一套规则 */
export async function applyMarkPaidTx(
  conn: TxConn,
  settlement: Pick<CommissionSettlementRow, 'id' | 'orderId' | 'amountCents'> & {
    settleStage?: string
  },
  actions: string[],
  orderCompletedAt: string,
  input: MarkSettlementPaidInput
): Promise<MarkSettlementPaidResult> {
  const status = deriveStageState(actions)
  if (status === 'reversed') {
    return { ok: false, reason: 'SETTLEMENT_REVERSED' } as const
  }
  if (status === 'offset') {
    return { ok: false, reason: 'SETTLEMENT_OFFSET' } as const
  }
  if (status === 'paid') {
    return { ok: false, reason: 'ALREADY_PAID' } as const
  }
  if (status === 'canceled') {
    return { ok: false, reason: 'SETTLEMENT_CANCELED' } as const
  }

  if (input.voucherId) {
    const [voucherRows] = await conn.query(
      'SELECT id FROM commission_settlement_vouchers WHERE id = ? AND settlementId = ? LIMIT 1',
      [input.voucherId, settlement.id]
    )
    if (!(voucherRows as Array<{ id?: string }>)[0]?.id) {
      return { ok: false, reason: 'VOUCHER_NOT_FOUND' } as const
    }
  }

  await insertOperationTx(conn, {
    settlementId: settlement.id,
    orderId: settlement.orderId,
    action: 'mark_paid',
    amountCents: Number(settlement.amountCents) || 0,
    voucherId: input.voucherId,
    operator: input,
    remark: input.remark,
  })

  const [paidRows] = await conn.query(
    'SELECT paidAt FROM commission_settlements WHERE id = ? LIMIT 1',
    [settlement.id]
  )
  // 只有订单已确认完成才可能进入结算；预付先打款、订单未完成时不能提前置为 settled
  const settled = orderCompletedAt
    ? await syncOrderSettledTx(conn, settlement.orderId)
    : false
  return {
    ok: true,
    settlementId: settlement.id,
    orderId: settlement.orderId,
    settleStage: settlement.settleStage === 'tail' ? 'tail' : 'prepay',
    status: 'paid',
    paidAt: toDateTimeString(
      (paidRows as Array<{ paidAt?: unknown }>)[0]?.paidAt || new Date()
    ),
    settled,
  } as const
}

/**
 * 标记结算单已打款：
 * - 只允许未取消的预付/尾款流水，已打款直接拒绝，防止重复付款；
 * - 可选绑定凭证（必须属于同一结算单）；
 * - 打款后重新推导订单 settled（预付+尾款都打款才置位）。
 */
export async function markSettlementPaidTx(
  input: MarkSettlementPaidInput
): Promise<MarkSettlementPaidResult> {
  return withTransaction(async (conn) => {
    const locked = await lockStageSettlementTx(conn, input.settlementId)
    if (!locked.ok) return locked

    // 团队尾款结算已确认/已打款的订单，逐单尾款入口不再重复打款；
    // 仅对仍可打款的流水校验，终态流水按原有规则拒绝。
    if (
      locked.settlement.settleStage === 'tail' &&
      deriveStageState(locked.actions) === 'pending'
    ) {
      // 尾款双重前置（§12.7）：源批次复核通过 + 交款确认，事务内二次校验。
      // 放在「仍可打款」分支内，避免已打款历史流水被新规则改写返回码。
      const gate = await assertOrderPayoutBatchReadyTx(conn, locked.settlement.orderId)
      if (!gate.ok) {
        return {
          ok: false,
          reason: gate.reason,
          batchId: gate.batchId,
          batchNo: gate.batchNo,
          missingConditions: gate.missingConditions,
        }
      }

      const [teamRows] = await conn.query(
        `SELECT h.status, h.settlementNo
           FROM team_tail_settlement_items i
           JOIN team_tail_settlements h ON h.id = i.teamSettlementId
          WHERE i.orderId = ? AND h.status IN ('confirmed', 'paid', 'no_payment')
          LIMIT 1`,
        [locked.settlement.orderId]
      )
      if ((teamRows as Array<{ status?: string }>)[0]?.status) {
        return { ok: false, reason: 'ORDER_IN_TEAM_SETTLEMENT' } as const
      }
    }

    return applyMarkPaidTx(
      conn,
      locked.settlement,
      locked.actions,
      locked.orderCompletedAt,
      input
    )
  })
}

export interface BatchPrepayPaidInput extends SettlementOperatorFields {
  /** 做单日期（北京时间自然日，YYYY-MM-DD） */
  date: string
  /** 团队名（与每日收单页面展示一致，空团队由调用方归一为 ''） */
  teamName: string
  /** 限定渠道经理；为空表示整个团队（跨渠道） */
  managerId?: string
  remark: string
}

/** 批量打款跳过原因：只跳过，不视为失败 */
export type BatchPrepayPaidSkipReason =
  | 'ALREADY_PAID'
  | 'SETTLEMENT_CANCELED'
  | 'SETTLEMENT_REVERSED'
  | 'SETTLEMENT_OFFSET'

export interface BatchPrepayPaidResult {
  date: string
  teamName: string
  managerId: string
  /** 实际标记成功的笔数 */
  paidCount: number
  /** 实际标记成功的预付金额合计（分） */
  paidAmountCents: number
  /** 本次实际打款成功的明细，供前端导出核对（不含任何渠道维度） */
  paid: Array<{
    settlementId: string
    orderId: string
    amountCents: number
    paidAt: string
  }>
  /** 因已打款/已作废/已冲正/已抵扣而跳过的明细 */
  skipped: Array<{
    settlementId: string
    orderId: string
    reason: BatchPrepayPaidSkipReason
  }>
}

/** 单阶段状态到跳过原因的映射（批量打款只跳过，不视为失败） */
function skipReasonForState(
  state: ReturnType<typeof deriveStageState>
): BatchPrepayPaidSkipReason | null {
  if (state === 'paid') return 'ALREADY_PAID'
  if (state === 'canceled') return 'SETTLEMENT_CANCELED'
  if (state === 'reversed') return 'SETTLEMENT_REVERSED'
  if (state === 'offset') return 'SETTLEMENT_OFFSET'
  return null
}

/**
 * 当日团队批量预付打款。
 *
 * - 范围：指定做单日期、已收单、预付流水未冲正、订单未删除/未合并的预付款；
 * - 规则：逐笔复用单条「标记已打款」执行体（同一事务、同一校验与操作人留痕）；
 * - 幂等：已打款/已作废/已冲正/已抵扣的流水直接跳过，不写第二条 mark_paid；
 * - 原子性：任意一笔出现非预期失败即抛错，整个事务回滚，不留半截打款状态。
 */
export async function batchMarkPrepayPaidTx(
  input: BatchPrepayPaidInput
): Promise<BatchPrepayPaidResult> {
  return withTransaction(async (conn) => {
    const params: unknown[] = [`${input.date} 00:00:00`, `${input.date} 00:00:00`, input.teamName]
    let sql = `
      SELECT s.id AS settlementId, s.orderId, s.amountCents, o.completedAt AS orderCompletedAt
      FROM commission_settlements s
      INNER JOIN orders o ON o.id = s.orderId
      LEFT JOIN users u ON u.id = o.userId
      INNER JOIN daily_order_receipts r ON r.orderId = o.id
      WHERE s.settleStage = 'prepay'
        AND s.reversalOfId = ''
        AND o.deleted = 0
        AND o.status <> 'merged'
        AND o.createdAt >= ?
        AND o.createdAt < DATE_ADD(?, INTERVAL 1 DAY)
        AND TRIM(COALESCE(NULLIF(o.teamName, ''), u.teamName, '')) = ?`
    if (input.managerId) {
      sql += ' AND o.managerId = ?'
      params.push(input.managerId)
    }
    sql += ' ORDER BY o.createdAt ASC, s.id ASC FOR UPDATE'

    const [candidateRows] = await conn.query(sql, params)
    const candidates = candidateRows as Array<{
      settlementId: string
      orderId: string
      amountCents: number | string
      orderCompletedAt?: unknown
    }>

    const result: BatchPrepayPaidResult = {
      date: input.date,
      teamName: input.teamName,
      managerId: input.managerId || '',
      paidCount: 0,
      paidAmountCents: 0,
      paid: [],
      skipped: [],
    }
    if (candidates.length === 0) return result

    const ids = candidates.map((row) => row.settlementId)
    const placeholders = ids.map(() => '?').join(',')
    const [actionRows] = await conn.query(
      `SELECT settlementId, action FROM commission_settlement_operations
       WHERE settlementId IN (${placeholders})
       ORDER BY createdAt ASC, id ASC`,
      ids
    )
    const actionsBySettlement = new Map<string, string[]>()
    for (const row of actionRows as Array<{ settlementId?: string; action?: string }>) {
      if (!row.settlementId || !row.action) continue
      const list = actionsBySettlement.get(row.settlementId) || []
      list.push(row.action)
      actionsBySettlement.set(row.settlementId, list)
    }

    for (const candidate of candidates) {
      const actions = actionsBySettlement.get(candidate.settlementId) || []
      const skipReason = skipReasonForState(deriveStageState(actions))
      if (skipReason) {
        result.skipped.push({
          settlementId: candidate.settlementId,
          orderId: candidate.orderId,
          reason: skipReason,
        })
        continue
      }

      const paid = await applyMarkPaidTx(
        conn,
        {
          id: candidate.settlementId,
          orderId: candidate.orderId,
          amountCents: candidate.amountCents,
          settleStage: 'prepay',
        },
        actions,
        toDateTimeString(candidate.orderCompletedAt),
        {
          settlementId: candidate.settlementId,
          voucherId: '',
          remark: input.remark,
          adminId: input.adminId,
          adminName: input.adminName,
          operatorRole: input.operatorRole,
          ip: input.ip,
          userAgent: input.userAgent,
        }
      )

      if (paid.ok) {
        result.paidCount += 1
        result.paidAmountCents += Number(candidate.amountCents) || 0
        result.paid.push({
          settlementId: candidate.settlementId,
          orderId: candidate.orderId,
          amountCents: Number(candidate.amountCents) || 0,
          paidAt: paid.paidAt,
        })
        continue
      }
      // 候选集已排除已打款/作废等状态，其余失败说明数据状态异常，整体回滚
      throw new Error(`批量预付打款失败：${paid.reason}（结算单 ${candidate.settlementId}）`)
    }

    return result
  })
}

/**
 * 取消预付结算单（仅预付、未打款、订单未确认完成）。
 * 只追加 cancel 动作，不删除历史轨迹；取消后订单不会因该流水结算。
 */
export async function cancelPrepaySettlementTx(
  input: SettlementStageActionInput
): Promise<SettlementStageActionResult> {
  return withTransaction(async (conn) => {
    const locked = await lockStageSettlementTx(conn, input.settlementId)
    if (!locked.ok) return locked

    const { settlement, actions } = locked
    if (settlement.settleStage !== 'prepay') {
      return { ok: false, reason: 'ONLY_PREPAY' } as const
    }
    const status = deriveStageState(actions)
    if (status === 'reversed') {
      return { ok: false, reason: 'SETTLEMENT_REVERSED' } as const
    }
    if (status === 'offset') {
      return { ok: false, reason: 'SETTLEMENT_OFFSET' } as const
    }
    if (status === 'paid') {
      return { ok: false, reason: 'ALREADY_PAID' } as const
    }

    // 订单已确认完成说明尾款已生成，此时作废预付会让两阶段账目失衡
    const [tailRows] = await conn.query(
      `SELECT id FROM commission_settlements
       WHERE orderId = ? AND settleStage = 'tail' AND reversalOfId = '' LIMIT 1`,
      [settlement.orderId]
    )
    if ((tailRows as Array<{ id?: string }>)[0]?.id) {
      return { ok: false, reason: 'ORDER_COMPLETED' } as const
    }

    if (deriveStageState(actions) === 'canceled') {
      return {
        ok: true,
        settlementId: settlement.id,
        orderId: settlement.orderId,
        status: 'canceled',
        changed: false,
      } as const
    }

    await insertOperationTx(conn, {
      settlementId: settlement.id,
      orderId: settlement.orderId,
      action: 'cancel',
      amountCents: Number(settlement.amountCents) || 0,
      operator: input,
      remark: input.remark || '后台核销：作废预付结算',
    })

    return {
      ok: true,
      settlementId: settlement.id,
      orderId: settlement.orderId,
      status: 'canceled',
      changed: true,
    } as const
  })
}

/**
 * 恢复被取消的预付结算单（仅预付、未打款）。
 * 已处于待打款状态时幂等返回，不重复写动作。
 */
export async function restorePrepaySettlementTx(
  input: SettlementStageActionInput
): Promise<SettlementStageActionResult> {
  return withTransaction(async (conn) => {
    const locked = await lockStageSettlementTx(conn, input.settlementId)
    if (!locked.ok) return locked

    const { settlement, actions } = locked
    if (settlement.settleStage !== 'prepay') {
      return { ok: false, reason: 'ONLY_PREPAY' } as const
    }
    const status = deriveStageState(actions)
    if (status === 'reversed') {
      return { ok: false, reason: 'SETTLEMENT_REVERSED' } as const
    }
    if (status === 'offset') {
      return { ok: false, reason: 'SETTLEMENT_OFFSET' } as const
    }
    if (status === 'paid') {
      return { ok: false, reason: 'ALREADY_PAID' } as const
    }
    if (status !== 'canceled') {
      return {
        ok: true,
        settlementId: settlement.id,
        orderId: settlement.orderId,
        status: 'pending',
        changed: false,
      } as const
    }

    await insertOperationTx(conn, {
      settlementId: settlement.id,
      orderId: settlement.orderId,
      action: 'restore',
      amountCents: Number(settlement.amountCents) || 0,
      operator: input,
      remark: input.remark || '后台核销：恢复预付结算',
    })

    return {
      ok: true,
      settlementId: settlement.id,
      orderId: settlement.orderId,
      status: 'pending',
      changed: true,
    } as const
  })
}

// ============ M5：人工退款冲正 / 人工抵扣 ============

export interface ReverseSettlementTxInput extends SettlementOperatorFields {
  settlementId: string
  refundNo: string
  amountCents: number
  refundedAt: string
  remark: string
}

export type ReverseSettlementTxResult =
  | {
      ok: true
      settlementId: string
      orderId: string
      status: 'reversed' | 'canceled'
      reversalSettlementId: string | null
      refundId: string
      refundNo: string
    }
  | {
      ok: false
      reason:
        | 'SETTLEMENT_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'NOT_PAYABLE_STAGE'
        | 'SETTLEMENT_NOT_PAID'
        | 'ALREADY_REVERSED'
        | 'REFUND_NO_EXISTS'
    }

export interface OffsetSettlementTxInput extends SettlementOperatorFields {
  settlementId: string
  offsetOrderId: string
  remark: string
}

export type OffsetSettlementTxResult =
  | {
      ok: true
      settlementId: string
      orderId: string
      status: 'offset'
      reversalSettlementId: string
      offsetOrderId: string
    }
  | {
      ok: false
      reason:
        | 'SETTLEMENT_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'NOT_PAYABLE_STAGE'
        | 'SETTLEMENT_NOT_PENDING'
        | 'ALREADY_OFFSET'
        | 'OFFSET_ORDER_INVALID'
        | 'OFFSET_ORDER_NOT_FOUND'
        | 'OFFSET_ORDER_PAYEE_MISMATCH'
        | 'OFFSET_ORDER_REFUND_MISSING'
        | 'OFFSET_AMOUNT_EXCEEDS_REFUND'
    }

/** 按原流水整额生成负数行；原流水金额与快照保持不变 */
async function insertReversalSettlementTx(
  conn: TxConn,
  input: {
    settlement: CommissionSettlementRow
    idempotencyKey: string
    offsetOrderId: string
    createdBy: string
  }
): Promise<string> {
  const original = input.settlement
  const reversalSettlementId = `cs_${randomUUID().replace(/-/g, '')}`
  await conn.query(
    `INSERT INTO commission_settlements
      (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
       reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
       payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
     VALUES (?, ?, ?, ?, 'reversal', ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      reversalSettlementId,
      original.orderId,
      original.commissionId,
      original.snapshotId,
      -Math.abs(Number(original.amountCents) || 0),
      toYuan(-Math.abs(Number(original.amountCents) || 0)),
      original.id,
      input.offsetOrderId,
      original.payeeNameSnapshot,
      original.payeePhoneSnapshot,
      original.payeeAccountSnapshot,
      original.productNameSnapshot,
      input.idempotencyKey,
      input.createdBy,
    ]
  )
  return reversalSettlementId
}

/**
 * 人工登记退款：已打款佣金按原流水整额冲正，待打款尾款直接作废。
 * 退款金额是实际退给客户的金额；订单状态与 commissions.paid 不回滚。
 */
export async function reverseSettlementTx(
  input: ReverseSettlementTxInput
): Promise<ReverseSettlementTxResult> {
  try {
    return await withTransaction(async (conn) => {
      const locked = await lockStageSettlementTx(conn, input.settlementId)
      if (!locked.ok) return locked

      const { settlement, actions } = locked
      const status = deriveStageState(actions)
      if (status === 'reversed') {
        return { ok: false, reason: 'ALREADY_REVERSED' } as const
      }
      const isPendingTail = status === 'pending' && settlement.settleStage === 'tail'
      if (status !== 'paid' && !isPendingTail) {
        return { ok: false, reason: 'SETTLEMENT_NOT_PAID' } as const
      }

      const refundId = `orf_${randomUUID().replace(/-/g, '')}`
      await conn.query(
        `INSERT INTO order_refunds
          (id, orderId, refundNo, amountCents, refundedAt, source, remark, createdBy, createdAt)
         VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, NOW())`,
        [
          refundId,
          settlement.orderId,
          input.refundNo,
          input.amountCents,
          input.refundedAt,
          input.remark,
          input.adminId,
        ]
      )

      if (isPendingTail) {
        await insertOperationTx(conn, {
          settlementId: settlement.id,
          orderId: settlement.orderId,
          action: 'cancel',
          amountCents: Number(settlement.amountCents) || 0,
          operator: input,
          remark: input.remark || `退款作废尾款：${input.refundNo}`,
        })
        return {
          ok: true,
          settlementId: settlement.id,
          orderId: settlement.orderId,
          status: 'canceled',
          reversalSettlementId: null,
          refundId,
          refundNo: input.refundNo,
        } as const
      }

      const reversalSettlementId = await insertReversalSettlementTx(conn, {
        settlement,
        idempotencyKey: `reversal:${input.refundNo}`,
        offsetOrderId: '',
        createdBy: input.adminId,
      })
      const amountCents = -Math.abs(Number(settlement.amountCents) || 0)
      await insertOperationTx(conn, {
        settlementId: settlement.id,
        orderId: settlement.orderId,
        action: 'reverse',
        amountCents,
        operator: input,
        remark: input.remark || `退款冲正：${input.refundNo}`,
      })

      return {
        ok: true,
        settlementId: settlement.id,
        orderId: settlement.orderId,
        status: 'reversed',
        reversalSettlementId,
        refundId,
        refundNo: input.refundNo,
      } as const
    })
  } catch (error) {
    if (isDuplicateKeyError(error, 'uniq_order_refunds_no')) {
      return { ok: false, reason: 'REFUND_NO_EXISTS' }
    }
    if (
      isDuplicateKeyError(error, 'uniq_cs_idempotency') ||
      isDuplicateKeyError(error, 'uniq_cs_order_stage_rev')
    ) {
      return { ok: false, reason: 'ALREADY_REVERSED' }
    }
    throw error
  }
}

interface LockedOffsetOrder {
  id?: string
  userPhone?: string | null
}

/** 按固定顺序锁定原结算订单与欠款订单，避免抵扣和退款登记并发超额。 */
async function lockOffsetOrdersTx(
  conn: TxConn,
  settlementId: string,
  offsetOrderId: string
): Promise<Map<string, LockedOffsetOrder> | null> {
  const [locatorRows] = await conn.query(
    'SELECT orderId FROM commission_settlements WHERE id = ? LIMIT 1',
    [settlementId]
  )
  const locator = (locatorRows as Array<{ orderId?: string }>)[0]
  if (!locator?.orderId) return null

  const orderIds = [...new Set([locator.orderId, offsetOrderId])].sort()
  const lockedOrders = new Map<string, LockedOffsetOrder>()
  for (const orderId of orderIds) {
    const [orderRows] = await conn.query(
      'SELECT id, userPhone FROM orders WHERE id = ? AND deleted = 0 LIMIT 1 FOR UPDATE',
      [orderId]
    )
    const order = (orderRows as Array<LockedOffsetOrder>)[0]
    if (order?.id) lockedOrders.set(orderId, order)
  }
  return lockedOrders
}

/** 返回退款登记扣除历史抵扣后的剩余额度；无有效退款时返回 null。 */
async function readRemainingRefundCentsTx(
  conn: TxConn,
  offsetOrderId: string
): Promise<number | null> {
  const [refundRows] = await conn.query(
    'SELECT COALESCE(SUM(amountCents), 0) AS refundCents FROM order_refunds WHERE orderId = ?',
    [offsetOrderId]
  )
  const refundCents = Number(
    (refundRows as Array<{ refundCents?: number | string }>)[0]?.refundCents
  )
  if (!Number.isFinite(refundCents) || refundCents <= 0) return null

  const [offsetRows] = await conn.query(
    `SELECT COALESCE(SUM(ABS(amountCents)), 0) AS offsetCents
     FROM commission_settlements WHERE direction = -1 AND offsetOrderId = ?`,
    [offsetOrderId]
  )
  const alreadyOffsetCents = Number(
    (offsetRows as Array<{ offsetCents?: number | string }>)[0]?.offsetCents
  )
  return refundCents - (Number.isFinite(alreadyOffsetCents) ? alreadyOffsetCents : 0)
}

/**
 * 将待打款佣金整额用于抵扣同一收款人的历史退款欠款。
 * 欠款订单必须已有人工退款登记；只追加负数流水与 offset 动作。
 */
export async function offsetSettlementTx(
  input: OffsetSettlementTxInput
): Promise<OffsetSettlementTxResult> {
  try {
    return await withTransaction(async (conn) => {
      const lockedOrders = await lockOffsetOrdersTx(conn, input.settlementId, input.offsetOrderId)
      if (!lockedOrders) return { ok: false, reason: 'SETTLEMENT_NOT_FOUND' } as const

      const locked = await lockStageSettlementTx(conn, input.settlementId)
      if (!locked.ok) return locked

      const { settlement, actions } = locked
      const status = deriveStageState(actions)
      if (status === 'offset') {
        return { ok: false, reason: 'ALREADY_OFFSET' } as const
      }
      if (status !== 'pending') {
        return { ok: false, reason: 'SETTLEMENT_NOT_PENDING' } as const
      }
      if (input.offsetOrderId === settlement.orderId) {
        return { ok: false, reason: 'OFFSET_ORDER_INVALID' } as const
      }

      const offsetOrder = lockedOrders.get(input.offsetOrderId)
      if (!offsetOrder?.id) {
        return { ok: false, reason: 'OFFSET_ORDER_NOT_FOUND' } as const
      }

      const payeePhone = String(settlement.payeePhoneSnapshot || '').trim()
      const offsetPhone = String(offsetOrder.userPhone || '').trim()
      if (!payeePhone || payeePhone !== offsetPhone) {
        return { ok: false, reason: 'OFFSET_ORDER_PAYEE_MISMATCH' } as const
      }

      const remainingCents = await readRemainingRefundCentsTx(conn, input.offsetOrderId)
      if (remainingCents === null) {
        return { ok: false, reason: 'OFFSET_ORDER_REFUND_MISSING' } as const
      }

      const amountCents = Math.abs(Number(settlement.amountCents) || 0)
      if (amountCents > remainingCents) {
        return { ok: false, reason: 'OFFSET_AMOUNT_EXCEEDS_REFUND' } as const
      }

      const reversalSettlementId = await insertReversalSettlementTx(conn, {
        settlement,
        idempotencyKey: `offset:${settlement.id}`,
        offsetOrderId: input.offsetOrderId,
        createdBy: input.adminId,
      })
      const operationAmountCents = -amountCents
      await insertOperationTx(conn, {
        settlementId: settlement.id,
        orderId: settlement.orderId,
        action: 'offset',
        amountCents: operationAmountCents,
        operator: input,
        remark: input.remark || `人工抵扣：欠款订单 ${input.offsetOrderId}`,
      })

      return {
        ok: true,
        settlementId: settlement.id,
        orderId: settlement.orderId,
        status: 'offset',
        reversalSettlementId,
        offsetOrderId: input.offsetOrderId,
      } as const
    })
  } catch (error) {
    if (
      isDuplicateKeyError(error, 'uniq_cs_idempotency') ||
      isDuplicateKeyError(error, 'uniq_cs_order_stage_rev')
    ) {
      return { ok: false, reason: 'ALREADY_OFFSET' }
    }
    throw error
  }
}
