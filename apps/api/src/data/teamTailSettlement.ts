import { randomUUID } from 'node:crypto'
import { query, queryOne, withTransaction } from '../db.js'
import logger from '../utils/logger.js'
import { beijingWallClockToIso, formatMySQLDateTime } from './utils.js'
import { beijingCompactStamp } from '../utils/timezone.js'
import { applyMarkPaidTx, deriveStageState, insertOperationTx } from './commissionSettlement.js'
import type { SettlementBatchRow, TxConn } from './settlement.js'
import { assertBatchPayoutReadyTx } from './settlementPayoutGate.js'
import { toYuan } from '../utils/moneyDualWrite.js'
import {
  readTeamTailPreview,
  type TeamTailCarryInSource,
  type TeamTailPreviewOrder,
  type TeamTailPreviewResult,
  type TeamTailPreviewTeam,
} from './teamTailPreview.js'

/**
 * 团队尾款结算单（P1：draft 快照；P2：确认与打款）。
 *
 * 只读口径来自 teamTailPreview；本模块负责：
 * - 把预览结果固化成快照（draft）；
 * - 管理员确认快照（confirmed，记录确认人/时间，禁止再重算）；
 * - 登记打款（paid，金额必须等于快照净额，回写尾款结算流水）；
 * - 驳回单预付扣减结案退款任务并写审计；
 * - 净额为负时挂账，不产生打款。
 *
 * 防重：
 * - 数据库唯一键 uniq_tts_batch_team(sourceBatchId, teamKey) 兜底并发；
 * - 明细唯一键 uniq_ttsi_settlement_order(teamSettlementId, orderId)；
 * - 确认/打款全部在事务内锁单头与明细，重复打款直接返回已 paid。
 */

export const TEAM_TAIL_CALC_VERSION = 'v2'
export const TEAM_TAIL_SETTLEMENT_STATUS = {
  DRAFT: 'draft',
  CONFIRMED: 'confirmed',
  PAID: 'paid',
  /** 净额为 0：确认即结案，不打款、不需要凭证 */
  NO_PAYMENT: 'no_payment',
} as const
export type TeamTailSettlementStatus =
  (typeof TEAM_TAIL_SETTLEMENT_STATUS)[keyof typeof TEAM_TAIL_SETTLEMENT_STATUS]

export const TEAM_TAIL_CARRYOVER_STATUS = {
  PENDING: 'pending',
  /** 挂账已被下一期结算单抵扣 */
  USED: 'used',
} as const

export const TEAM_TAIL_DEFAULT_CARRYOVER_MEMO = '结转至下一期团队尾款结算抵扣'

/** 团队尾款凭证复用 settlement_vouchers，不新建凭证表 */
export const TEAM_TAIL_VOUCHER_SCOPE = 'team_tail_payout'

export interface TeamTailSettlementOperator {
  id: string
  name: string
  role?: string
  ip?: string
  userAgent?: string
}

export interface TeamTailSettlementRecord {
  id: string
  settlementNo: string
  sourceBatchId: string
  managerId: string
  managerNameSnapshot: string
  teamKey: string
  teamNameSnapshot: string
  status: string
  calcVersion: string
  orderCount: number
  qualifiedCount: number
  rejectedCount: number
  pendingCount: number
  exceptionCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingTailCents: number
  netAmountCents: number
  settlementDirection: string
  carryoverCents: number
  /** 本期抵扣的往期挂账合计（分） */
  carryInCents: number
  /** 抵扣来源单号与金额摘要 */
  carryInSourceSummary: string
  /** 本单挂账被哪张结算单抵扣 */
  carryoverUsedBySettlementId: string
  carryoverUsedBySettlementNo: string
  carryoverUsedAt: string | null
  /** 累计调整额（分），正数增加应付、负数减少应付 */
  adjustmentCents: number
  recalcCount: number
  calculatedBy: string
  calculatedAt: string
  lastRecalculatedBy: string
  lastRecalculatedAt: string | null
  confirmedBy: string
  confirmedAt: string | null
  paidBy: string
  paidAt: string | null
  paidAmountCents: number
  voucherId: string
  voucherNo: string
  payRemark: string
  carryoverMemo: string
  carryoverStatus: string
  remark: string
  createdAt: string
  updatedAt: string
}

export interface TeamTailSettlementItemRecord {
  id: string
  teamSettlementId: string
  orderId: string
  teamNameSnapshot: string
  productNameSnapshot: string
  orderStatusSnapshot: string
  kind: string
  completedAtSnapshot: string | null
  snapshotTailCents: number
  /** 快照预付金额（下单时固化） */
  snapshotPrepayCents: number
  /** 未打款预付并入尾款的金额；> 0 即「0 预付订单」标记 */
  prepayRolledIntoTailCents: number
  /** 生成快照时的预付阶段状态 */
  prepayStatus: string
  paidTailDeductionCents: number
  qualifiedTailCents: number
  paidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  deductionCents: number
  netCents: number
  pendingTailCents: number
  exceptionLabels: string
  commissionSettlementId: string
  prepayRefundTaskId: string
  createdAt: string
  /** 详情/导出时回查 orders 得到的复合码标记（快照表不落该列，历史快照同样可展示） */
  isCompoundCode?: boolean
  /** 详情/导出时回查 orders.remark 得到的券商备注；非复合码订单为空 */
  orderRemark?: string
}

export interface TeamTailSettlementRecalcLogRecord {
  id: string
  teamSettlementId: string
  beforeNetAmountCents: number
  afterNetAmountCents: number
  reason: string
  operatorId: string
  operatorName: string
  createdAt: string
}

export interface TeamTailSettlementDeductionLogRecord {
  id: string
  teamSettlementId: string
  orderId: string
  deductionCents: number
  prepayRefundTaskId: string
  taskStatus: string
  remark: string
  operatorId: string
  operatorName: string
  createdAt: string
}

export interface TeamTailSettlementAdjustmentRecord {
  id: string
  teamSettlementId: string
  beforeNetAmountCents: number
  afterNetAmountCents: number
  adjustAmountCents: number
  reason: string
  operatorId: string
  operatorName: string
  createdAt: string
}

/** 挂账抵扣关联：source 的挂账被 target 抵扣 */
export interface TeamTailSettlementCarryoverLinkRecord {
  id: string
  sourceSettlementId: string
  sourceSettlementNo: string
  targetSettlementId: string
  targetSettlementNo: string
  amountCents: number
  createdAt: string
}

export interface TeamTailSettlementVoucherRecord {
  id: string
  fileName: string
  fileUrl: string
  mime: string
  size: number
  uploadedBy: string
  uploadedAt: string
}

export interface TeamTailSettlementDetail {
  settlement: TeamTailSettlementRecord
  items: TeamTailSettlementItemRecord[]
  recalcLogs: TeamTailSettlementRecalcLogRecord[]
  deductionLogs: TeamTailSettlementDeductionLogRecord[]
  adjustments: TeamTailSettlementAdjustmentRecord[]
  vouchers: TeamTailSettlementVoucherRecord[]
  /** 本单抵扣的往期挂账来源 */
  carryInLinks: TeamTailSettlementCarryoverLinkRecord[]
  /** 本单挂账被哪些下期单抵扣 */
  carryoverUsedLinks: TeamTailSettlementCarryoverLinkRecord[]
}

export interface TeamTailSettlementOrderConflict {
  orderId: string
  teamSettlementId: string
  settlementNo: string
  status: string
}

export type ConfirmTeamTailSettlementResult =
  | {
      ok: true
      settlement: TeamTailSettlementRecord
      idempotent: boolean
      closedDeductionCount: number
      /** 净额为 0，确认后直接结案（no_payment） */
      closedAsNoPayment: boolean
    }
  | {
      ok: false
      reason:
        | 'NOT_FOUND'
        | 'ALREADY_PAID'
        | 'NOT_DRAFT'
        | 'ORDER_CONFLICT'
        | 'DEDUCTION_CONFLICT'
        | 'BATCH_MISSING'
        | 'BATCH_NOT_REVIEWED'
        | 'BATCH_FUNDING_NOT_CONFIRMED'
      conflicts?: TeamTailSettlementOrderConflict[]
      /** 尾款双重前置拦截时的定位信息（§12.7） */
      batchId?: string
      batchNo?: string
      missingConditions?: Array<'REVIEW' | 'FUNDING'>
    }

export type PayTeamTailSettlementResult =
  | {
      ok: true
      settlement: TeamTailSettlementRecord
      alreadyPaid: boolean
      paidOrderCount: number
      paidTailCents: number
      /** 已登记打款但订单未能回写 settled 的笔数（0 为正常） */
      unsettledOrderCount: number
    }
  | {
      ok: false
      reason:
        | 'NOT_FOUND'
        | 'NOT_CONFIRMED'
        | 'NO_PAYMENT_REQUIRED'
        | 'CARRYOVER_NOT_PAYABLE'
        | 'AMOUNT_MISMATCH'
        | 'VOUCHER_REQUIRED'
        | 'ORDER_CONFLICT'
        | 'SNAPSHOT_ITEM_INVALID'
        | 'TAIL_ALREADY_PAID'
        | 'TAIL_STATE_INVALID'
        | 'BATCH_MISSING'
        | 'BATCH_NOT_REVIEWED'
        | 'BATCH_FUNDING_NOT_CONFIRMED'
        | 'VOUCHER_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'DEDUCTION_CONFLICT'
      expectedNetAmountCents?: number
      conflicts?: TeamTailSettlementOrderConflict[]
      orderId?: string
      /** 尾款双重前置拦截时的定位信息（§12.7） */
      batchId?: string
      batchNo?: string
      missingConditions?: Array<'REVIEW' | 'FUNDING'>
    }

/** 确认后退回 draft：记录操作人与原因，允许重新生成/重算 */
export type ReopenTeamTailSettlementResult =
  | { ok: true; settlement: TeamTailSettlementRecord }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_REOPENABLE' | 'REASON_REQUIRED' | 'ALREADY_CARRIED_IN' }

/** 调整单：仅 draft/confirmed 可调，调整后回 draft 待重新确认 */
export type AdjustTeamTailSettlementResult =
  | { ok: true; settlement: TeamTailSettlementRecord; adjustment: TeamTailSettlementAdjustmentRecord }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_ADJUSTABLE' | 'REASON_REQUIRED' | 'NO_CHANGE' }

export interface GenerateTeamTailSettlementsResult {
  createdCount: number
  existingCount: number
  settlements: TeamTailSettlementRecord[]
  /** 已存在而跳过生成的团队（含原因），便于补生成时逐团队回报 */
  skippedTeams: Array<{ teamKey: string; teamName: string; reason: 'existing' }>
}

/** 历史批次补生成 dry-run：逐团队给出将新建/跳过与异常原因，不写库 */
export interface TeamTailBackfillTeamPreview {
  teamKey: string
  teamName: string
  orderCount: number
  qualifiedCount: number
  exceptionCount: number
  preCarryNetAmountCents: number
  carryInCents: number
  carryInSourceSummary: string
  netAmountCents: number
  settlementDirection: 'payable' | 'carryover'
  carryoverCents: number
  /** create：将生成 draft；skip_existing：该团队已生成，直接跳过 */
  action: 'create' | 'skip_existing'
  existingSettlementId: string
  existingSettlementNo: string
  existingStatus: string
  /** 该团队异常原因（已打款/已退款/已删除/批次成员已释放等），仅提示不阻断 */
  anomalyLabels: string[]
}

export interface TeamTailBackfillPreview {
  batchId: string
  batchNo: string
  teams: TeamTailBackfillTeamPreview[]
  createCount: number
  skipCount: number
  anomalyTeamCount: number
  generatedAt: string
}

/** 只读体检命中的更早期次挂账来源 */
export interface TeamTailCarryoverHealthSource {
  settlementId: string
  settlementNo: string
  sourceBatchNo: string
  periodAt: string
  amountCents: number
  status: string
}

/** 疑似漏抵扣历史挂账的结算单：仅提示，不自动回填 */
export interface TeamTailCarryoverHealthAnomaly {
  settlementId: string
  settlementNo: string
  teamKey: string
  teamName: string
  status: string
  carryInCents: number
  netAmountCents: number
  sources: TeamTailCarryoverHealthSource[]
}

export interface TeamTailCarryoverHealthResult {
  batchId: string
  batchNo: string
  checkedCount: number
  anomalyCount: number
  anomalies: TeamTailCarryoverHealthAnomaly[]
  generatedAt: string
}

export type RecalculateTeamTailSettlementResult =
  | { ok: true; settlement: TeamTailSettlementRecord }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_DRAFT' | 'TEAM_NOT_FOUND' }

const NUMBER_HEADER_KEYS = [
  'orderCount',
  'qualifiedCount',
  'rejectedCount',
  'pendingCount',
  'exceptionCount',
  'qualifiedTailCents',
  'prepayRolledIntoTailCents',
  'paidTailDeductionCents',
  'rejectedPaidPrepayCents',
  'rejectedPaidTailCents',
  'refundedCents',
  'reversalCents',
  'offsetRecoveredCents',
  'rejectedDeductionCents',
  'pendingTailCents',
  'netAmountCents',
  'carryoverCents',
  'carryInCents',
  'adjustmentCents',
  'recalcCount',
] as const

const NUMBER_ITEM_KEYS = [
  'snapshotTailCents',
  'snapshotPrepayCents',
  'prepayRolledIntoTailCents',
  'paidTailDeductionCents',
  'qualifiedTailCents',
  'paidPrepayCents',
  'rejectedPaidTailCents',
  'refundedCents',
  'reversalCents',
  'offsetRecoveredCents',
  'deductionCents',
  'netCents',
  'pendingTailCents',
] as const

const HEADER_COLUMNS = [
  'id',
  'settlementNo',
  'sourceBatchId',
  'managerId',
  'managerNameSnapshot',
  'teamKey',
  'teamNameSnapshot',
  'status',
  'calcVersion',
  ...NUMBER_HEADER_KEYS,
  'netAmount',
  'settlementDirection',
  'carryInSourceSummary',
  'calculatedBy',
  'calculatedAt',
  'lastRecalculatedBy',
  'lastRecalculatedAt',
  'remark',
  'createdAt',
  'updatedAt',
] as const

const ITEM_COLUMNS = [
  'id',
  'teamSettlementId',
  'orderId',
  'teamNameSnapshot',
  'productNameSnapshot',
  'orderStatusSnapshot',
  'kind',
  'completedAtSnapshot',
  ...NUMBER_ITEM_KEYS,
  'prepayStatus',
  'exceptionLabels',
  'createdAt',
] as const

function toNumber(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 读路径时间字段统一转 ISO 瞬时（口径 A），避免前端二次 +8 */
function toDateTime(value: unknown): string {
  if (!value) return ''
  return beijingWallClockToIso(value instanceof Date ? value : String(value))
}

function mapHeaderRow(row: Record<string, unknown>): TeamTailSettlementRecord {
  const result: Record<string, unknown> = {
    id: String(row.id || ''),
    settlementNo: String(row.settlementNo || ''),
    sourceBatchId: String(row.sourceBatchId || ''),
    managerId: String(row.managerId || ''),
    managerNameSnapshot: String(row.managerNameSnapshot || ''),
    teamKey: String(row.teamKey || ''),
    teamNameSnapshot: String(row.teamNameSnapshot || ''),
    status: String(row.status || ''),
    calcVersion: String(row.calcVersion || ''),
    settlementDirection: String(row.settlementDirection || 'payable'),
    calculatedBy: String(row.calculatedBy || ''),
    calculatedAt: toDateTime(row.calculatedAt),
    lastRecalculatedBy: String(row.lastRecalculatedBy || ''),
    lastRecalculatedAt: row.lastRecalculatedAt ? toDateTime(row.lastRecalculatedAt) : null,
    confirmedBy: String(row.confirmedBy || ''),
    confirmedAt: row.confirmedAt ? toDateTime(row.confirmedAt) : null,
    paidBy: String(row.paidBy || ''),
    paidAt: row.paidAt ? toDateTime(row.paidAt) : null,
    paidAmountCents: toNumber(row.paidAmountCents),
    voucherId: String(row.voucherId || ''),
    voucherNo: String(row.voucherNo || ''),
    payRemark: String(row.payRemark || ''),
    carryoverMemo: String(row.carryoverMemo || ''),
    carryoverStatus: String(row.carryoverStatus || ''),
    carryInSourceSummary: String(row.carryInSourceSummary || ''),
    carryoverUsedBySettlementId: String(row.carryoverUsedBySettlementId || ''),
    carryoverUsedBySettlementNo: String(row.carryoverUsedBySettlementNo || ''),
    carryoverUsedAt: row.carryoverUsedAt ? toDateTime(row.carryoverUsedAt) : null,
    remark: String(row.remark || ''),
    createdAt: toDateTime(row.createdAt),
    updatedAt: toDateTime(row.updatedAt),
  }
  for (const key of NUMBER_HEADER_KEYS) result[key] = toNumber(row[key])
  return result as unknown as TeamTailSettlementRecord
}

function mapItemRow(row: Record<string, unknown>): TeamTailSettlementItemRecord {
  const result: Record<string, unknown> = {
    id: String(row.id || ''),
    teamSettlementId: String(row.teamSettlementId || ''),
    orderId: String(row.orderId || ''),
    teamNameSnapshot: String(row.teamNameSnapshot || ''),
    productNameSnapshot: String(row.productNameSnapshot || ''),
    orderStatusSnapshot: String(row.orderStatusSnapshot || ''),
    kind: String(row.kind || ''),
    completedAtSnapshot: row.completedAtSnapshot ? toDateTime(row.completedAtSnapshot) : null,
    prepayStatus: String(row.prepayStatus || ''),
    exceptionLabels: String(row.exceptionLabels || ''),
    commissionSettlementId: String(row.commissionSettlementId || ''),
    prepayRefundTaskId: String(row.prepayRefundTaskId || ''),
    createdAt: toDateTime(row.createdAt),
  }
  for (const key of NUMBER_ITEM_KEYS) result[key] = toNumber(row[key])
  return result as unknown as TeamTailSettlementItemRecord
}

function mapRecalcLogRow(row: Record<string, unknown>): TeamTailSettlementRecalcLogRecord {
  return {
    id: String(row.id || ''),
    teamSettlementId: String(row.teamSettlementId || ''),
    beforeNetAmountCents: toNumber(row.beforeNetAmountCents),
    afterNetAmountCents: toNumber(row.afterNetAmountCents),
    reason: String(row.reason || ''),
    operatorId: String(row.operatorId || ''),
    operatorName: String(row.operatorName || ''),
    createdAt: toDateTime(row.createdAt),
  }
}

function mapDeductionLogRow(row: Record<string, unknown>): TeamTailSettlementDeductionLogRecord {
  return {
    id: String(row.id || ''),
    teamSettlementId: String(row.teamSettlementId || ''),
    orderId: String(row.orderId || ''),
    deductionCents: toNumber(row.deductionCents),
    prepayRefundTaskId: String(row.prepayRefundTaskId || ''),
    taskStatus: String(row.taskStatus || ''),
    remark: String(row.remark || ''),
    operatorId: String(row.operatorId || ''),
    operatorName: String(row.operatorName || ''),
    createdAt: toDateTime(row.createdAt),
  }
}

function mapAdjustmentRow(row: Record<string, unknown>): TeamTailSettlementAdjustmentRecord {
  return {
    id: String(row.id || ''),
    teamSettlementId: String(row.teamSettlementId || ''),
    beforeNetAmountCents: toNumber(row.beforeNetAmountCents),
    afterNetAmountCents: toNumber(row.afterNetAmountCents),
    adjustAmountCents: toNumber(row.adjustAmountCents),
    reason: String(row.reason || ''),
    operatorId: String(row.operatorId || ''),
    operatorName: String(row.operatorName || ''),
    createdAt: toDateTime(row.createdAt),
  }
}

function mapCarryoverLinkRow(row: Record<string, unknown>): TeamTailSettlementCarryoverLinkRecord {
  return {
    id: String(row.id || ''),
    sourceSettlementId: String(row.sourceSettlementId || ''),
    sourceSettlementNo: String(row.sourceSettlementNo || ''),
    targetSettlementId: String(row.targetSettlementId || ''),
    targetSettlementNo: String(row.targetSettlementNo || ''),
    amountCents: toNumber(row.amountCents),
    createdAt: toDateTime(row.createdAt),
  }
}

function buildSettlementNo(now: Date, index: number): string {
  const stamp = beijingCompactStamp(now)
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0')
  return `TTS${stamp}${String(index + 1).padStart(2, '0')}${suffix}`
}

/** 抵扣来源摘要，便于在列表/详情直接展示；完整明细见关联表 */
export function formatCarryInSummary(sources: TeamTailCarryInSource[] | undefined): string {
  if (!sources || sources.length === 0) return ''
  return sources
    .map((source) => `${source.settlementNo}:${(source.amountCents / 100).toFixed(2)}`)
    .join('；')
    .slice(0, 500)
}

/** 纯映射：把 P0 预览结果转成待写入的单头与明细，便于单测 */
export function buildTeamTailSettlementDrafts(
  preview: TeamTailPreviewResult,
  operator: TeamTailSettlementOperator,
  now: Date = new Date()
): Array<{ header: TeamTailSettlementRecord; items: TeamTailSettlementItemRecord[] }> {
  return preview.teams.map((team, index) => {
    const headerId = `tts_${randomUUID().replace(/-/g, '')}`
    const calculatedAt = formatMySQLDateTime(now) || ''
    const items = preview.orders
      .filter((order) => order.teamKey === team.teamKey)
      .map((order) => ({
        id: `ttsi_${randomUUID().replace(/-/g, '')}`,
        teamSettlementId: headerId,
        orderId: order.orderId,
        teamNameSnapshot: order.teamName,
        productNameSnapshot: order.productName,
        orderStatusSnapshot: order.orderStatus,
        kind: order.kind,
        completedAtSnapshot: formatMySQLDateTime(order.completedAt),
        snapshotTailCents: order.snapshotTailCents,
        snapshotPrepayCents: order.snapshotPrepayCents,
        prepayRolledIntoTailCents: order.prepayRolledIntoTailCents,
        prepayStatus: order.prepayStatus,
        paidTailDeductionCents: order.paidTailDeductionCents,
        qualifiedTailCents: order.qualifiedTailCents,
        paidPrepayCents: order.paidPrepayCents,
        rejectedPaidTailCents: order.rejectedPaidTailCents,
        refundedCents: order.refundedCents,
        reversalCents: order.reversalCents,
        offsetRecoveredCents: order.offsetRecoveredCents,
        deductionCents: order.deductionCents,
        netCents: order.netCents,
        pendingTailCents: order.pendingTailCents,
        exceptionLabels: JSON.stringify(order.exceptionLabels),
        commissionSettlementId: '',
        prepayRefundTaskId: '',
        createdAt: calculatedAt,
      }))
    return {
      header: {
        id: headerId,
        settlementNo: buildSettlementNo(now, index),
        sourceBatchId: preview.batch.id,
        managerId: team.managerId,
        managerNameSnapshot: preview.batch.managerNameSnapshot,
        teamKey: team.teamKey,
        teamNameSnapshot: team.teamName,
        status: TEAM_TAIL_SETTLEMENT_STATUS.DRAFT,
        calcVersion: TEAM_TAIL_CALC_VERSION,
        orderCount: team.orderCount,
        qualifiedCount: team.qualifiedCount,
        rejectedCount: team.rejectedCount,
        pendingCount: team.pendingCount,
        exceptionCount: team.exceptionCount,
        qualifiedTailCents: team.qualifiedTailCents,
        prepayRolledIntoTailCents: team.prepayRolledIntoTailCents,
        paidTailDeductionCents: team.paidTailDeductionCents,
        rejectedPaidPrepayCents: team.rejectedPaidPrepayCents,
        rejectedPaidTailCents: team.rejectedPaidTailCents,
        refundedCents: team.refundedCents,
        reversalCents: team.reversalCents,
        offsetRecoveredCents: team.offsetRecoveredCents,
        rejectedDeductionCents: team.rejectedDeductionCents,
        pendingTailCents: team.pendingTailCents,
        netAmountCents: team.netAmountCents,
        settlementDirection: team.settlementDirection,
        carryoverCents: team.carryoverCents,
        carryInCents: team.carryInCents ?? 0,
        carryInSourceSummary: formatCarryInSummary(team.carryInSources),
        carryoverUsedBySettlementId: '',
        carryoverUsedBySettlementNo: '',
        carryoverUsedAt: null,
        adjustmentCents: 0,
        recalcCount: 0,
        calculatedBy: operator.name,
        calculatedAt,
        lastRecalculatedBy: '',
        lastRecalculatedAt: null,
        confirmedBy: '',
        confirmedAt: null,
        paidBy: '',
        paidAt: null,
        paidAmountCents: 0,
        voucherId: '',
        voucherNo: '',
        payRemark: '',
        carryoverMemo: '',
        carryoverStatus: '',
        remark: '',
        createdAt: calculatedAt,
        updatedAt: calculatedAt,
      },
      items,
    }
  })
}

function headerValues(header: TeamTailSettlementRecord): unknown[] {
  return HEADER_COLUMNS.map((column) =>
    column === 'netAmount'
      ? toYuan(header.netAmountCents)
      : header[column as keyof TeamTailSettlementRecord] ?? null
  )
}

function itemValues(item: TeamTailSettlementItemRecord): unknown[] {
  return ITEM_COLUMNS.map((column) => item[column] ?? null)
}

async function insertHeaderTx(conn: TxConn, header: TeamTailSettlementRecord): Promise<void> {
  await conn.query(
    `INSERT INTO team_tail_settlements (${HEADER_COLUMNS.join(', ')})
     VALUES (${HEADER_COLUMNS.map(() => '?').join(', ')})`,
    headerValues(header)
  )
}

async function insertItemsTx(
  conn: TxConn,
  items: TeamTailSettlementItemRecord[]
): Promise<void> {
  for (const item of items) {
    await conn.query(
      `INSERT INTO team_tail_settlement_items (${ITEM_COLUMNS.join(', ')})
       VALUES (${ITEM_COLUMNS.map(() => '?').join(', ')})`,
      itemValues(item)
    )
  }
}

async function listByBatchTx(conn: TxConn, batchId: string): Promise<TeamTailSettlementRecord[]> {
  const [rows] = await conn.query(
    `SELECT * FROM team_tail_settlements
     WHERE sourceBatchId = ?
     ORDER BY teamNameSnapshot ASC, id ASC`,
    [batchId]
  )
  return (rows as Array<Record<string, unknown>>).map(mapHeaderRow)
}

/**
 * 生成 draft 快照：同批次同团队重复生成直接返回已有单。
 * 事务内先查后插，并由唯一键兜底并发。
 *
 * P4：生成时在同一事务内锁定同团队更早期次的 pending 挂账，
 * 作为 carryIn 抵扣本期净额，并写入抵扣关联、把来源单标记为「已使用」，
 * 保证同一笔挂账不会被两张结算单重复抵扣。
 */
export async function generateTeamTailSettlementDrafts(params: {
  batch: SettlementBatchRow
  preview: TeamTailPreviewResult
  operator: TeamTailSettlementOperator
}): Promise<GenerateTeamTailSettlementsResult> {
  const drafts = buildTeamTailSettlementDrafts(params.preview, params.operator)
  const periodAt =
    params.batch.fundingConfirmedAt || params.batch.completedAt || params.batch.createdAt || ''
  const result = await withTransaction(async (conn) => {
    // 锁批次，避免同一批次并发生成时重复计算写入
    await conn.query('SELECT id FROM settlement_batches WHERE id = ? FOR UPDATE', [
      params.batch.id,
    ])
    let createdCount = 0
    let existingCount = 0
    const skippedTeams: GenerateTeamTailSettlementsResult['skippedTeams'] = []
    for (const draft of drafts) {
      const [existingRows] = await conn.query(
        'SELECT id FROM team_tail_settlements WHERE sourceBatchId = ? AND teamKey = ? LIMIT 1',
        [params.batch.id, draft.header.teamKey]
      )
      if ((existingRows as unknown[]).length > 0) {
        existingCount += 1
        skippedTeams.push({
          teamKey: draft.header.teamKey,
          teamName: draft.header.teamNameSnapshot,
          reason: 'existing',
        })
        continue
      }
      try {
        // 事务内重新锁定来源，避免并发批次同时抵扣同一笔挂账
        const sources = await listPendingCarryoverSourcesTx(conn, {
          batchId: params.batch.id,
          periodAt,
          teamKey: draft.header.teamKey,
        })
        applyCarryInToHeader(draft.header, sources)
        await insertHeaderTx(conn, draft.header)
        await insertItemsTx(conn, draft.items)
        await linkCarryoverTx(conn, draft.header, sources)
        createdCount += 1
      } catch (error) {
        // 并发下另一个事务先插入：唯一键兜底，回读后计为已存在
        if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error
        existingCount += 1
        skippedTeams.push({
          teamKey: draft.header.teamKey,
          teamName: draft.header.teamNameSnapshot,
          reason: 'existing',
        })
      }
    }
    const settlements = await listByBatchTx(conn, params.batch.id)
    return { createdCount, existingCount, settlements, skippedTeams }
  })
  return result
}

export async function listTeamTailSettlementsByBatch(
  batchId: string
): Promise<TeamTailSettlementRecord[]> {
  const rows = (await query(
    `SELECT * FROM team_tail_settlements
     WHERE sourceBatchId = ?
     ORDER BY teamNameSnapshot ASC, id ASC`,
    [batchId]
  )) as Array<Record<string, unknown>>
  return rows.map(mapHeaderRow)
}

export async function readTeamTailSettlement(
  id: string
): Promise<TeamTailSettlementRecord | null> {
  const row = await queryOne<Record<string, unknown>>(
    'SELECT * FROM team_tail_settlements WHERE id = ? LIMIT 1',
    [id]
  )
  return row ? mapHeaderRow(row) : null
}

/**
 * 详情用：按 orderId 回查 orders 补「复合码标记 + 券商备注」。
 * 快照表只落财务口径，不含 orders.remark；收单备注在收单前后都允许修正，
 * 因此这里取订单当前值，历史快照无需重新生成也能展示。
 */
async function attachLiveCompoundRemarks(
  items: TeamTailSettlementItemRecord[]
): Promise<TeamTailSettlementItemRecord[]> {
  if (items.length === 0) return items
  const orderRows = await readOrdersForTeamTailExport([
    ...new Set(items.map((item) => item.orderId).filter(Boolean)),
  ])
  const orderMap = new Map(orderRows.map((row) => [row.id, row]))
  for (const item of items) {
    const order = orderMap.get(item.orderId)
    item.isCompoundCode = isCompoundOrderRow(order)
    item.orderRemark = item.isCompoundCode ? String(order?.remark || '').trim() : ''
  }
  return items
}

export async function readTeamTailSettlementDetail(
  id: string
): Promise<TeamTailSettlementDetail | null> {
  const settlement = await readTeamTailSettlement(id)
  if (!settlement) return null
  const itemRows = (await query(
    `SELECT * FROM team_tail_settlement_items
     WHERE teamSettlementId = ?
     ORDER BY teamNameSnapshot ASC, orderId ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  const logRows = (await query(
    `SELECT * FROM team_tail_settlement_recalc_logs
     WHERE teamSettlementId = ?
     ORDER BY createdAt ASC, id ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  const deductionRows = (await query(
    `SELECT * FROM team_tail_settlement_deduction_logs
     WHERE teamSettlementId = ?
     ORDER BY createdAt ASC, id ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  const adjustmentRows = (await query(
    `SELECT * FROM team_tail_settlement_adjustments
     WHERE teamSettlementId = ?
     ORDER BY createdAt ASC, id ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  const carryInLinkRows = (await query(
    `SELECT l.id, l.sourceSettlementId, l.targetSettlementId, l.amountCents, l.createdAt,
            s.settlementNo AS sourceSettlementNo, t.settlementNo AS targetSettlementNo
       FROM team_tail_settlement_carryover_links l
       JOIN team_tail_settlements s ON s.id = l.sourceSettlementId
       JOIN team_tail_settlements t ON t.id = l.targetSettlementId
      WHERE l.targetSettlementId = ?
      ORDER BY l.createdAt ASC, l.id ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  const carryoverUsedLinkRows = (await query(
    `SELECT l.id, l.sourceSettlementId, l.targetSettlementId, l.amountCents, l.createdAt,
            s.settlementNo AS sourceSettlementNo, t.settlementNo AS targetSettlementNo
       FROM team_tail_settlement_carryover_links l
       JOIN team_tail_settlements s ON s.id = l.sourceSettlementId
       JOIN team_tail_settlements t ON t.id = l.targetSettlementId
      WHERE l.sourceSettlementId = ?
      ORDER BY l.createdAt ASC, l.id ASC`,
    [id]
  )) as Array<Record<string, unknown>>
  return {
    settlement,
    items: await attachLiveCompoundRemarks(itemRows.map(mapItemRow)),
    recalcLogs: logRows.map(mapRecalcLogRow),
    deductionLogs: deductionRows.map(mapDeductionLogRow),
    adjustments: adjustmentRows.map(mapAdjustmentRow),
    vouchers: await readTeamTailSettlementVouchers(id),
    carryInLinks: carryInLinkRows.map(mapCarryoverLinkRow),
    carryoverUsedLinks: carryoverUsedLinkRows.map(mapCarryoverLinkRow),
  }
}

/** 导出用：一次取多张快照单的逐单明细（按团队、订单号排序） */
export async function listTeamTailSettlementItemsBySettlementIds(
  settlementIds: string[]
): Promise<TeamTailSettlementItemRecord[]> {
  if (settlementIds.length === 0) return []
  const placeholders = settlementIds.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT * FROM team_tail_settlement_items
      WHERE teamSettlementId IN (${placeholders})
      ORDER BY teamNameSnapshot ASC, orderId ASC`,
    settlementIds
  )) as Array<Record<string, unknown>>
  return rows.map(mapItemRow)
}

/**
 * 收付款关联用：结算单 → 团队用户 ID（orders.userId，去重保序）。
 * 仅按 ID 关联，不再用团队名匹配；无归属订单的单不返回。
 */
export async function listTeamUserIdsBySettlementIds(
  settlementIds: string[]
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  if (settlementIds.length === 0) return result
  const placeholders = settlementIds.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT DISTINCT tsi.teamSettlementId AS teamSettlementId, o.userId AS userId
       FROM team_tail_settlement_items tsi
       JOIN orders o ON o.id = tsi.orderId
      WHERE tsi.teamSettlementId IN (${placeholders})
        AND o.userId <> ''
      ORDER BY tsi.teamSettlementId ASC, o.userId ASC`,
    settlementIds
  )) as Array<{ teamSettlementId: string; userId: string }>
  for (const row of rows) {
    const list = result.get(row.teamSettlementId)
    if (list) list.push(row.userId)
    else result.set(row.teamSettlementId, [row.userId])
  }
  return result
}

/** 导出用订单补充信息；不过滤 deleted，导出需要保留并标注已删除订单 */
export interface TeamTailExportOrderRow {
  id: string
  userName: string
  userPhone: string
  productName: string
  optionLabel: string
  productPrice: string | number | null
  createdAt: string | Date | null
  rejectReason: string
  deleted: number | boolean | null
  /** 券商备注（orders.remark，复合码订单在收单确认/交单中心填写） */
  remark: string | null
  isCompoundCode: number | boolean | null
}

export async function readOrdersForTeamTailExport(
  orderIds: string[]
): Promise<TeamTailExportOrderRow[]> {
  if (orderIds.length === 0) return []
  const placeholders = orderIds.map(() => '?').join(', ')
  return (await query(
    `SELECT id, userName, userPhone, productName, optionLabel, productPrice,
            createdAt, rejectReason, deleted, remark, isCompoundCode
       FROM orders WHERE id IN (${placeholders})`,
    orderIds
  )) as TeamTailExportOrderRow[]
}

/** orders.isCompoundCode 兼容 0/1 与 true/false 两种驱动返回值 */
export function isCompoundOrderRow(
  row: Pick<TeamTailExportOrderRow, 'isCompoundCode'> | null | undefined
): boolean {
  return row?.isCompoundCode === true || Number(row?.isCompoundCode) === 1
}

/** 导出用佣金快照：预付应付金额（快照口径） */
export interface TeamTailExportPrepayRow {
  orderId: string
  prepayAmountCents: number | string | null
}

export async function readCommissionSnapshotsForTeamTailExport(
  orderIds: string[]
): Promise<TeamTailExportPrepayRow[]> {
  if (orderIds.length === 0) return []
  const placeholders = orderIds.map(() => '?').join(', ')
  return (await query(
    `SELECT orderId, prepayAmountCents
       FROM commission_snapshots WHERE orderId IN (${placeholders})`,
    orderIds
  )) as TeamTailExportPrepayRow[]
}

/** 团队尾款凭证：复用 settlement_vouchers，scope=team_tail_payout */
export async function readTeamTailSettlementVouchers(
  id: string
): Promise<TeamTailSettlementVoucherRecord[]> {
  const rows = (await query(
    `SELECT id, fileName, fileUrl, mime, size, uploadedBy, uploadedAt
       FROM settlement_vouchers
      WHERE scope = ? AND itemId = ?
      ORDER BY uploadedAt ASC, id ASC`,
    [TEAM_TAIL_VOUCHER_SCOPE, id]
  )) as Array<Record<string, unknown>>
  return rows.map(mapVoucherRow)
}

/** 批量读取多个团队结算单的凭证，按 itemId 分组（列表页一次查询） */
export async function listTeamTailSettlementVouchersByIds(
  ids: string[]
): Promise<Map<string, TeamTailSettlementVoucherRecord[]>> {
  const result = new Map<string, TeamTailSettlementVoucherRecord[]>()
  if (ids.length === 0) return result
  const placeholders = ids.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT itemId, id, fileName, fileUrl, mime, size, uploadedBy, uploadedAt
       FROM settlement_vouchers
      WHERE scope = ? AND itemId IN (${placeholders})
      ORDER BY uploadedAt ASC, id ASC`,
    [TEAM_TAIL_VOUCHER_SCOPE, ...ids]
  )) as Array<Record<string, unknown>>
  for (const row of rows) {
    const itemId = String(row.itemId || '')
    const list = result.get(itemId) || []
    list.push(mapVoucherRow(row))
    result.set(itemId, list)
  }
  return result
}

function mapVoucherRow(row: Record<string, unknown>): TeamTailSettlementVoucherRecord {
  return {
    id: String(row.id || ''),
    fileName: String(row.fileName || ''),
    fileUrl: String(row.fileUrl || ''),
    mime: String(row.mime || ''),
    size: toNumber(row.size),
    uploadedBy: String(row.uploadedBy || ''),
    uploadedAt: toDateTime(row.uploadedAt),
  }
}

/**
 * 上传/替换团队凭证后把「当前生效凭证」指向新行。
 * 旧行保留在 settlement_vouchers 作为历史，不删除。
 */
export async function updateTeamTailSettlementVoucherId(
  id: string,
  voucherId: string
): Promise<boolean> {
  const result = (await query(
    `UPDATE team_tail_settlements
        SET voucherId = ?, updatedAt = NOW()
      WHERE id = ? AND status NOT IN ('paid', 'no_payment')`,
    [voucherId, id]
  )) as { affectedRows?: number }
  return Number(result?.affectedRows) > 0
}

interface CarryoverSourceRow {
  teamKey: string
  settlementId: string
  settlementNo: string
  amountCents: number | string
}

/** 同团队更早期次、仍 pending 且未被使用的挂账来源 */
async function listPendingCarryoverSources(params: {
  batchId: string
  periodAt: string
  teamKeys: string[]
}): Promise<Map<string, TeamTailCarryInSource[]>> {
  const result = new Map<string, TeamTailCarryInSource[]>()
  if (params.teamKeys.length === 0) return result
  const rows = (await query(
    `SELECT s.teamKey AS teamKey, s.id AS settlementId, s.settlementNo AS settlementNo,
            s.carryoverCents AS amountCents
       FROM team_tail_settlements s
       JOIN settlement_batches b ON b.id = s.sourceBatchId
      WHERE s.sourceBatchId <> ?
        AND s.carryoverStatus = 'pending'
        AND (s.carryoverUsedBySettlementId IS NULL OR s.carryoverUsedBySettlementId = '')
        AND COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) < ?
        AND s.teamKey IN (${params.teamKeys.map(() => '?').join(', ')})
      ORDER BY s.teamKey ASC, COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) ASC,
               s.id ASC`,
    [params.batchId, params.periodAt, ...params.teamKeys]
  )) as CarryoverSourceRow[]
  for (const row of rows) {
    const list = result.get(row.teamKey) || []
    list.push({
      settlementId: row.settlementId,
      settlementNo: row.settlementNo,
      amountCents: toNumber(row.amountCents),
    })
    result.set(row.teamKey, list)
  }
  return result
}

/** 本批次已生成的结算单已锁定/抵扣的挂账来源（调整单退回 draft 后仍需保留） */
async function listCarryoverLinksForBatch(
  batchId: string
): Promise<Map<string, TeamTailCarryInSource[]>> {
  const result = new Map<string, TeamTailCarryInSource[]>()
  const rows = (await query(
    `SELECT s.teamKey AS teamKey, l.sourceSettlementId AS settlementId,
            s.settlementNo AS settlementNo, l.amountCents AS amountCents
       FROM team_tail_settlement_carryover_links l
       JOIN team_tail_settlements s ON s.id = l.sourceSettlementId
       JOIN team_tail_settlements t ON t.id = l.targetSettlementId
      WHERE t.sourceBatchId = ?
      ORDER BY s.teamKey ASC, l.createdAt ASC, l.id ASC`,
    [batchId]
  )) as CarryoverSourceRow[]
  for (const row of rows) {
    const list = result.get(row.teamKey) || []
    list.push({
      settlementId: row.settlementId,
      settlementNo: row.settlementNo,
      amountCents: toNumber(row.amountCents),
    })
    result.set(row.teamKey, list)
  }
  return result
}

/**
 * 预览 + 往期挂账抵扣（P4）。
 * 抵扣来源 = 同团队更早期次的 pending 挂账 + 本批次已存在的抵扣关联；
 * 净额 = 本期基础净额 − carryIn；负净额继续挂账，0 走 no_payment。
 */
export async function readTeamTailPreviewWithCarryIn(
  batch: SettlementBatchRow
): Promise<TeamTailPreviewResult> {
  const preview = await readTeamTailPreview(batch)
  if (preview.teams.length === 0) {
    return { ...preview, totals: { ...preview.totals, carryInCents: 0 } }
  }

  const periodAt =
    batch.fundingConfirmedAt || batch.completedAt || batch.createdAt || ''
  const teamKeys = preview.teams.map((team) => team.teamKey)
  const [pending, linked] = await Promise.all([
    listPendingCarryoverSources({ batchId: batch.id, periodAt, teamKeys }),
    listCarryoverLinksForBatch(batch.id),
  ])

  const teams = preview.teams.map((team) => {
    const merged = new Map<string, TeamTailCarryInSource>()
    for (const source of pending.get(team.teamKey) || []) {
      merged.set(source.settlementId, source)
    }
    for (const source of linked.get(team.teamKey) || []) {
      if (!merged.has(source.settlementId)) merged.set(source.settlementId, source)
    }
    const carryInSources = [...merged.values()]
    const carryInCents = carryInSources.reduce((sum, source) => sum + source.amountCents, 0)
    const netAmountCents = team.preCarryNetAmountCents - carryInCents
    return {
      ...team,
      carryInCents,
      carryInSources,
      netAmountCents,
      settlementDirection: (netAmountCents < 0 ? 'carryover' : 'payable') as
        | 'carryover'
        | 'payable',
      carryoverCents: netAmountCents < 0 ? Math.abs(netAmountCents) : 0,
    }
  })

  const totals = {
    ...preview.totals,
    carryInCents: teams.reduce((sum, team) => sum + team.carryInCents, 0),
    netAmountCents: teams.reduce((sum, team) => sum + team.netAmountCents, 0),
  }
  return { ...preview, teams, totals }
}

/**
 * 历史批次补生成 dry-run：复用预览 + 挂账口径，逐团队给出将新建/跳过与异常原因，不写库。
 * 已存在的团队返回 skip_existing，异常只提示不阻断其他团队。
 */
export async function readTeamTailBackfillPreview(
  batch: SettlementBatchRow
): Promise<TeamTailBackfillPreview> {
  const [preview, existingSettlements] = await Promise.all([
    readTeamTailPreviewWithCarryIn(batch),
    listTeamTailSettlementsByBatch(batch.id),
  ])
  const existingByTeam = new Map(existingSettlements.map((item) => [item.teamKey, item]))
  const ordersByTeam = new Map<string, TeamTailPreviewOrder[]>()
  for (const order of preview.orders) {
    const list = ordersByTeam.get(order.teamKey) || []
    list.push(order)
    ordersByTeam.set(order.teamKey, list)
  }

  const teams: TeamTailBackfillTeamPreview[] = preview.teams.map((team) => {
    const existing = existingByTeam.get(team.teamKey)
    const labels = new Set<string>()
    for (const order of ordersByTeam.get(team.teamKey) || []) {
      for (const label of order.exceptionLabels) labels.add(label)
      if (order.orderStatus === 'refunded') labels.add('订单已退款')
      if (order.paidTailDeductionCents > 0) labels.add('订单尾款已打款')
      if (order.prepayRolledIntoTailCents > 0) labels.add('未付预付已并入尾款')
    }
    return {
      teamKey: team.teamKey,
      teamName: team.teamName,
      orderCount: team.orderCount,
      qualifiedCount: team.qualifiedCount,
      exceptionCount: team.exceptionCount,
      preCarryNetAmountCents: team.preCarryNetAmountCents,
      carryInCents: team.carryInCents,
      carryInSourceSummary: formatCarryInSummary(team.carryInSources),
      netAmountCents: team.netAmountCents,
      settlementDirection: team.settlementDirection,
      carryoverCents: team.carryoverCents,
      action: existing ? 'skip_existing' : 'create',
      existingSettlementId: existing?.id || '',
      existingSettlementNo: existing?.settlementNo || '',
      existingStatus: existing?.status || '',
      anomalyLabels: [...labels],
    }
  })

  return {
    batchId: batch.id,
    batchNo: batch.batchNo,
    teams,
    createCount: teams.filter((team) => team.action === 'create').length,
    skipCount: teams.filter((team) => team.action === 'skip_existing').length,
    anomalyTeamCount: teams.filter(
      (team) => team.action === 'create' && team.anomalyLabels.length > 0
    ).length,
    generatedAt: new Date().toISOString(),
  }
}

/**
 * 纯计算（只读体检）：找出 carryInCents=0、但同团队存在更早期次 pending 挂账的结算单。
 *
 * 防误报：
 * - carryInCents > 0 视为已正常抵扣，直接跳过；
 * - 已有抵扣关联（links）的单跳过，避免 carryInCents 与关联不一致时误报；
 * - 来源必须同团队且业务时间严格早于本批次；
 * - 来源金额 <= 0 忽略。
 */
export function computeTeamTailCarryoverAnomalies(params: {
  settlements: TeamTailSettlementRecord[]
  sources: Array<TeamTailCarryoverHealthSource & { teamKey: string }>
  linkedTargetIds: Iterable<string>
  periodAt: string
}): TeamTailCarryoverHealthAnomaly[] {
  const linked = new Set(params.linkedTargetIds)
  const sourcesByTeam = new Map<string, TeamTailCarryoverHealthSource[]>()
  for (const source of params.sources) {
    if (source.amountCents <= 0) continue
    // periodAt 为空时不去比较，保持与生成逻辑一致（生成时同样按空值处理）
    if (params.periodAt && !(source.periodAt < params.periodAt)) continue
    const list = sourcesByTeam.get(source.teamKey) || []
    list.push({
      settlementId: source.settlementId,
      settlementNo: source.settlementNo,
      sourceBatchNo: source.sourceBatchNo,
      periodAt: source.periodAt,
      amountCents: source.amountCents,
      status: source.status,
    })
    sourcesByTeam.set(source.teamKey, list)
  }

  const anomalies: TeamTailCarryoverHealthAnomaly[] = []
  for (const settlement of params.settlements) {
    if (settlement.carryInCents !== 0) continue
    if (linked.has(settlement.id)) continue
    const sources = sourcesByTeam.get(settlement.teamKey)
    if (!sources || sources.length === 0) continue
    anomalies.push({
      settlementId: settlement.id,
      settlementNo: settlement.settlementNo,
      teamKey: settlement.teamKey,
      teamName: settlement.teamNameSnapshot,
      status: settlement.status,
      carryInCents: settlement.carryInCents,
      netAmountCents: settlement.netAmountCents,
      sources,
    })
  }
  return anomalies
}

/**
 * 只读体检（不写库、不改单）：批次内结算单是否存在历史漏抵扣。
 * 查询口径与生成时 listPendingCarryoverSources 一致，只是不锁行、不标记 used。
 */
export async function readTeamTailCarryoverHealth(
  batch: SettlementBatchRow
): Promise<TeamTailCarryoverHealthResult> {
  const settlements = await listTeamTailSettlementsByBatch(batch.id)
  const periodAt = batch.fundingConfirmedAt || batch.completedAt || batch.createdAt || ''
  const generatedAt = new Date().toISOString()
  if (settlements.length === 0) {
    return {
      batchId: batch.id,
      batchNo: batch.batchNo,
      checkedCount: 0,
      anomalyCount: 0,
      anomalies: [],
      generatedAt,
    }
  }

  const teamKeys = [...new Set(settlements.map((item) => item.teamKey))]
  const [sourceRows, linkRows] = await Promise.all([
    query(
      `SELECT s.teamKey AS teamKey, s.id AS settlementId, s.settlementNo AS settlementNo,
              s.carryoverCents AS amountCents, s.status AS status,
              b.batchNo AS sourceBatchNo,
              COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) AS periodAt
         FROM team_tail_settlements s
         JOIN settlement_batches b ON b.id = s.sourceBatchId
        WHERE s.sourceBatchId <> ?
          AND s.carryoverStatus = 'pending'
          AND (s.carryoverUsedBySettlementId IS NULL OR s.carryoverUsedBySettlementId = '')
          AND COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) < ?
          AND s.teamKey IN (${teamKeys.map(() => '?').join(', ')})
        ORDER BY s.teamKey ASC, COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) ASC,
                 s.id ASC`,
      [batch.id, periodAt, ...teamKeys]
    ) as Promise<Array<Record<string, unknown>>>,
    query(
      `SELECT DISTINCT targetSettlementId
         FROM team_tail_settlement_carryover_links
        WHERE targetSettlementId IN (${settlements.map(() => '?').join(', ')})`,
      settlements.map((item) => item.id)
    ) as Promise<Array<Record<string, unknown>>>,
  ])

  const sources = sourceRows.map((row) => ({
    teamKey: String(row.teamKey || ''),
    settlementId: String(row.settlementId || ''),
    settlementNo: String(row.settlementNo || ''),
    sourceBatchNo: String(row.sourceBatchNo || ''),
    periodAt: toDateTime(row.periodAt),
    amountCents: toNumber(row.amountCents),
    status: String(row.status || ''),
  }))
  const anomalies = computeTeamTailCarryoverAnomalies({
    settlements,
    sources,
    linkedTargetIds: linkRows.map((row) => String(row.targetSettlementId || '')),
    periodAt,
  })

  return {
    batchId: batch.id,
    batchNo: batch.batchNo,
    checkedCount: settlements.length,
    anomalyCount: anomalies.length,
    anomalies,
    generatedAt,
  }
}

function preCarryNetOf(header: TeamTailSettlementRecord): number {
  return (
    header.qualifiedTailCents - header.paidTailDeductionCents - header.rejectedDeductionCents
  )
}

/** 纯计算：把往期挂账抵扣到单头（不改库）：净额 = 本期净额 − carryIn */
function applyCarryInToHeader(
  header: TeamTailSettlementRecord,
  sources: TeamTailCarryInSource[]
): void {
  const carryInCents = sources.reduce((sum, source) => sum + source.amountCents, 0)
  const netAmountCents = preCarryNetOf(header) - carryInCents
  header.carryInCents = carryInCents
  header.carryInSourceSummary = formatCarryInSummary(sources)
  header.netAmountCents = netAmountCents
  header.settlementDirection = netAmountCents < 0 ? 'carryover' : 'payable'
  header.carryoverCents = netAmountCents < 0 ? Math.abs(netAmountCents) : 0
}

/**
 * 事务内锁定同团队更早期次、仍 pending 且未被使用的挂账来源。
 * periodAt 用结算批次的业务时间（到账/完成/创建），保证「下期」按时间顺序判定；
 * FOR UPDATE 让并发生成串行化，避免同一笔挂账被两张单同时抵扣。
 */
async function listPendingCarryoverSourcesTx(
  conn: TxConn,
  params: { batchId: string; periodAt: string; teamKey: string }
): Promise<TeamTailCarryInSource[]> {
  const [rows] = await conn.query(
    `SELECT s.id AS settlementId, s.settlementNo AS settlementNo,
            s.carryoverCents AS amountCents
       FROM team_tail_settlements s
       JOIN settlement_batches b ON b.id = s.sourceBatchId
      WHERE s.teamKey = ?
        AND s.sourceBatchId <> ?
        AND s.carryoverStatus = 'pending'
        AND (s.carryoverUsedBySettlementId IS NULL OR s.carryoverUsedBySettlementId = '')
        AND COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) < ?
      ORDER BY COALESCE(b.fundingConfirmedAt, b.completedAt, b.createdAt) ASC, s.id ASC
      FOR UPDATE`,
    [params.teamKey, params.batchId, params.periodAt]
  )
  return (
    rows as Array<{ settlementId?: unknown; settlementNo?: unknown; amountCents?: unknown }>
  ).map((row) => ({
    settlementId: String(row.settlementId || ''),
    settlementNo: String(row.settlementNo || ''),
    amountCents: toNumber(row.amountCents),
  }))
}

/** 写入抵扣关联，并把来源单标记为已使用（附抵扣单与时间） */
async function linkCarryoverTx(
  conn: TxConn,
  header: TeamTailSettlementRecord,
  sources: TeamTailCarryInSource[]
): Promise<void> {
  if (sources.length === 0) return
  const sourceIds = sources.map((source) => source.settlementId)
  const [linkedRows] = await conn.query(
    `SELECT sourceSettlementId FROM team_tail_settlement_carryover_links
      WHERE sourceSettlementId IN (${sourceIds.map(() => '?').join(', ')})
      FOR UPDATE`,
    sourceIds
  )
  if ((linkedRows as unknown[]).length > 0) {
    throw new Error('CARRYOVER_ALREADY_LINKED')
  }
  for (const source of sources) {
    await conn.query(
      `INSERT INTO team_tail_settlement_carryover_links
        (id, sourceSettlementId, targetSettlementId, amountCents, createdAt)
       VALUES (?, ?, ?, ?, NOW())`,
      [
        `ttscl_${randomUUID().replace(/-/g, '')}`,
        source.settlementId,
        header.id,
        source.amountCents,
      ]
    )
    const [updated] = await conn.query(
      `UPDATE team_tail_settlements
          SET carryoverStatus = 'used', carryoverUsedBySettlementId = ?,
              carryoverUsedBySettlementNo = ?, carryoverUsedAt = NOW(), updatedAt = NOW()
        WHERE id = ? AND carryoverStatus = 'pending'
          AND (carryoverUsedBySettlementId IS NULL OR carryoverUsedBySettlementId = '')`,
      [header.id, header.settlementNo, source.settlementId]
    )
    if ((updated as { affectedRows?: number })?.affectedRows !== 1) {
      throw new Error('CARRYOVER_ALREADY_USED')
    }
  }
}

/** 重算 draft 前释放本单已占用的挂账来源，随后按最新数据重新抵扣 */
async function releaseCarryoverLinksTx(conn: TxConn, targetId: string): Promise<void> {
  const [rows] = await conn.query(
    `SELECT sourceSettlementId FROM team_tail_settlement_carryover_links
      WHERE targetSettlementId = ? FOR UPDATE`,
    [targetId]
  )
  const sourceIds = (rows as Array<{ sourceSettlementId?: string }>)
    .map((row) => String(row.sourceSettlementId || ''))
    .filter(Boolean)
  if (sourceIds.length > 0) {
    await conn.query(
      `UPDATE team_tail_settlements
          SET carryoverStatus = 'pending', carryoverUsedBySettlementId = '',
              carryoverUsedBySettlementNo = '', carryoverUsedAt = NULL, updatedAt = NOW()
        WHERE id IN (${sourceIds.map(() => '?').join(', ')})
          AND carryoverUsedBySettlementId = ?`,
      [...sourceIds, targetId]
    )
  }
  await conn.query('DELETE FROM team_tail_settlement_carryover_links WHERE targetSettlementId = ?', [
    targetId,
  ])
}

/**
 * 重算 draft 快照：
 * - 仅 draft 可重算，其它状态直接拒绝；
 * - 重算会删除并重建明细，同时写重算日志（前后净额、原因、操作人），并累加 recalcCount；
 * - 行锁串行化同一张单的重算与并发请求。
 */
export async function recalculateTeamTailSettlementDraft(params: {
  id: string
  team: TeamTailPreviewTeam
  orders: TeamTailPreviewOrder[]
  operator: TeamTailSettlementOperator
  reason: string
  /** 批次业务时间，用于判定「更早期次」的挂账来源 */
  periodAt: string
}): Promise<RecalculateTeamTailSettlementResult> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      'SELECT * FROM team_tail_settlements WHERE id = ? FOR UPDATE',
      [params.id]
    )
    const currentRows = rows as Array<Record<string, unknown>>
    if (currentRows.length === 0) return { ok: false as const, reason: 'NOT_FOUND' as const }
    const current = mapHeaderRow(currentRows[0])
    if (current.status !== TEAM_TAIL_SETTLEMENT_STATUS.DRAFT) {
      return { ok: false as const, reason: 'NOT_DRAFT' as const }
    }

    const header: TeamTailSettlementRecord = {
      ...current,
      orderCount: params.team.orderCount,
      qualifiedCount: params.team.qualifiedCount,
      rejectedCount: params.team.rejectedCount,
      pendingCount: params.team.pendingCount,
      exceptionCount: params.team.exceptionCount,
      qualifiedTailCents: params.team.qualifiedTailCents,
      prepayRolledIntoTailCents: params.team.prepayRolledIntoTailCents,
      paidTailDeductionCents: params.team.paidTailDeductionCents,
      rejectedPaidPrepayCents: params.team.rejectedPaidPrepayCents,
      rejectedPaidTailCents: params.team.rejectedPaidTailCents,
      refundedCents: params.team.refundedCents,
      reversalCents: params.team.reversalCents,
      offsetRecoveredCents: params.team.offsetRecoveredCents,
      rejectedDeductionCents: params.team.rejectedDeductionCents,
      pendingTailCents: params.team.pendingTailCents,
      netAmountCents: params.team.netAmountCents,
      settlementDirection: params.team.settlementDirection,
      carryoverCents: params.team.carryoverCents,
      carryInCents: params.team.carryInCents,
      carryInSourceSummary: formatCarryInSummary(params.team.carryInSources),
      adjustmentCents: 0,
      calcVersion: TEAM_TAIL_CALC_VERSION,
      recalcCount: current.recalcCount + 1,
      lastRecalculatedBy: params.operator.name,
      lastRecalculatedAt: formatMySQLDateTime(new Date()) || '',
      updatedAt: formatMySQLDateTime(new Date()) || '',
    }

    // 先释放本单已占用的挂账，再按最新数据重新抵扣，避免重复占用或漏抵
    await releaseCarryoverLinksTx(conn, header.id)
    const carryoverSources = await listPendingCarryoverSourcesTx(conn, {
      batchId: header.sourceBatchId,
      periodAt: params.periodAt,
      teamKey: header.teamKey,
    })
    applyCarryInToHeader(header, carryoverSources)

    await conn.query(
      `UPDATE team_tail_settlements SET
         orderCount = ?, qualifiedCount = ?, rejectedCount = ?, pendingCount = ?,
         exceptionCount = ?, qualifiedTailCents = ?, prepayRolledIntoTailCents = ?,
         paidTailDeductionCents = ?,
         rejectedPaidPrepayCents = ?, rejectedPaidTailCents = ?, refundedCents = ?,
         reversalCents = ?, offsetRecoveredCents = ?, rejectedDeductionCents = ?,
         pendingTailCents = ?, netAmountCents = ?, netAmount = ?, settlementDirection = ?,
         carryoverCents = ?, carryInCents = ?, carryInSourceSummary = ?,
         adjustmentCents = 0, calcVersion = ?, recalcCount = ?, lastRecalculatedBy = ?,
         lastRecalculatedAt = NOW(), updatedAt = NOW()
       WHERE id = ? AND status = ?`,
      [
        header.orderCount,
        header.qualifiedCount,
        header.rejectedCount,
        header.pendingCount,
        header.exceptionCount,
        header.qualifiedTailCents,
        header.prepayRolledIntoTailCents,
        header.paidTailDeductionCents,
        header.rejectedPaidPrepayCents,
        header.rejectedPaidTailCents,
        header.refundedCents,
        header.reversalCents,
        header.offsetRecoveredCents,
        header.rejectedDeductionCents,
        header.pendingTailCents,
        header.netAmountCents,
        toYuan(header.netAmountCents),
        header.settlementDirection,
        header.carryoverCents,
        header.carryInCents,
        header.carryInSourceSummary,
        TEAM_TAIL_CALC_VERSION,
        header.recalcCount,
        header.lastRecalculatedBy,
        header.id,
        TEAM_TAIL_SETTLEMENT_STATUS.DRAFT,
      ]
    )

    await conn.query('DELETE FROM team_tail_settlement_items WHERE teamSettlementId = ?', [
      header.id,
    ])
    const items = params.orders
      .filter((order) => order.teamKey === header.teamKey)
      .map((order) => ({
        id: `ttsi_${randomUUID().replace(/-/g, '')}`,
        teamSettlementId: header.id,
        orderId: order.orderId,
        teamNameSnapshot: order.teamName,
        productNameSnapshot: order.productName,
        orderStatusSnapshot: order.orderStatus,
        kind: order.kind,
        completedAtSnapshot: formatMySQLDateTime(order.completedAt),
        snapshotTailCents: order.snapshotTailCents,
        snapshotPrepayCents: order.snapshotPrepayCents,
        prepayRolledIntoTailCents: order.prepayRolledIntoTailCents,
        prepayStatus: order.prepayStatus,
        paidTailDeductionCents: order.paidTailDeductionCents,
        qualifiedTailCents: order.qualifiedTailCents,
        paidPrepayCents: order.paidPrepayCents,
        rejectedPaidTailCents: order.rejectedPaidTailCents,
        refundedCents: order.refundedCents,
        reversalCents: order.reversalCents,
        offsetRecoveredCents: order.offsetRecoveredCents,
        deductionCents: order.deductionCents,
        netCents: order.netCents,
        pendingTailCents: order.pendingTailCents,
        exceptionLabels: JSON.stringify(order.exceptionLabels),
        commissionSettlementId: '',
        prepayRefundTaskId: '',
        createdAt: formatMySQLDateTime(new Date()) || '',
      }))
    await insertItemsTx(conn, items)
    await linkCarryoverTx(conn, header, carryoverSources)

    await conn.query(
      `INSERT INTO team_tail_settlement_recalc_logs
        (id, teamSettlementId, beforeNetAmountCents, afterNetAmountCents, reason,
         operatorId, operatorName, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        `ttsr_${randomUUID().replace(/-/g, '')}`,
        header.id,
        current.netAmountCents,
        header.netAmountCents,
        params.reason,
        params.operator.id,
        params.operator.name,
      ]
    )

    return { ok: true as const, settlement: { ...header, status: current.status } }
  })
}

type PayFailureReason = Extract<PayTeamTailSettlementResult, { ok: false }>['reason']

interface PayFailureDetails {
  orderId?: string
  expectedNetAmountCents?: number
  conflicts?: TeamTailSettlementOrderConflict[]
}

/** 事务内中止：抛出后回滚已写入的尾款/退款任务，再由外层翻译成业务结果 */
class TeamTailTxAbort extends Error {
  constructor(
    readonly reason: PayFailureReason,
    readonly details: PayFailureDetails = {}
  ) {
    super(reason)
    this.name = 'TeamTailTxAbort'
  }
}

interface TailSettlementTxRow {
  id: string
  orderId: string
  amountCents: number | string
}

interface OrderPayeeTxRow {
  id: string
  userName: string | null
  userPhone: string | null
  fundAccount: string | null
  productName: string | null
  optionLabel: string | null
  completedAt: string | Date | null
}

function isDuplicateKey(error: unknown): boolean {
  const err = error as { code?: string; errno?: number }
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062
}

async function readHeaderTx(
  conn: TxConn,
  id: string
): Promise<TeamTailSettlementRecord | null> {
  const [rows] = await conn.query(
    'SELECT * FROM team_tail_settlements WHERE id = ? LIMIT 1 FOR UPDATE',
    [id]
  )
  const row = (rows as Array<Record<string, unknown>>)[0]
  return row ? mapHeaderRow(row) : null
}

async function readItemsTx(
  conn: TxConn,
  id: string,
  lock = false
): Promise<TeamTailSettlementItemRecord[]> {
  const [rows] = await conn.query(
    `SELECT * FROM team_tail_settlement_items
      WHERE teamSettlementId = ?
      ORDER BY orderId ASC${lock ? ' FOR UPDATE' : ''}`,
    [id]
  )
  return (rows as Array<Record<string, unknown>>).map(mapItemRow)
}

/**
 * 同一订单不能出现在两张「会产生付款」的团队结算单里。
 *
 * 只对 kind='qualified' 或 netCents > 0 的明细判冲突：
 * 驳回 0 元明细（kind='rejected'，netCents 恒 <= 0）从未产生打款，
 * 复审合格后走补充结算批次时不能再被历史单挡住；
 * 反之，合格单（含已付尾款被扣减、netCents 归零的）仍必须拦截，防重复发放。
 */
async function findOrderConflictsTx(
  conn: TxConn,
  orderIds: string[],
  excludeId: string
): Promise<TeamTailSettlementOrderConflict[]> {
  const ids = [...new Set(orderIds.filter(Boolean))]
  if (ids.length === 0) return []
  const placeholders = ids.map(() => '?').join(',')
  const [rows] = await conn.query(
    `SELECT i.orderId, h.id AS teamSettlementId, h.settlementNo, h.status
       FROM team_tail_settlement_items i
       JOIN team_tail_settlements h ON h.id = i.teamSettlementId
      WHERE i.orderId IN (${placeholders})
        AND h.id <> ?
        AND (i.kind = 'qualified' OR i.netCents > 0)
        AND h.status IN ('confirmed', 'paid', 'no_payment')
      ORDER BY i.orderId ASC
      LIMIT 50`,
    [...ids, excludeId]
  )
  return (rows as Array<Record<string, unknown>>).map((row) => ({
    orderId: String(row.orderId || ''),
    teamSettlementId: String(row.teamSettlementId || ''),
    settlementNo: String(row.settlementNo || ''),
    status: String(row.status || ''),
  }))
}

/**
 * 驳回单预付扣减结案：
 * - 待退款任务置为 offset，并写明「随团队尾款结算抵扣」与关联结算单；
 * - 已退款任务只记录，不重复退款；无任务也写审计；
 * - 明细回填 prepayRefundTaskId。
 */
async function settleDeductionsTx(
  conn: TxConn,
  header: TeamTailSettlementRecord,
  items: TeamTailSettlementItemRecord[],
  operator: TeamTailSettlementOperator
): Promise<number> {
  let closedCount = 0
  for (const item of items) {
    if (item.kind !== 'rejected' || item.deductionCents <= 0) continue

    const [taskRows] = await conn.query(
      'SELECT * FROM prepay_refund_tasks WHERE orderId = ? LIMIT 1 FOR UPDATE',
      [item.orderId]
    )
    const task = (taskRows as Array<Record<string, unknown>>)[0]
    let taskStatus = 'none'
    let taskId = ''
    let remark = `无应退任务，随团队尾款结算单 ${header.settlementNo} 抵扣`

    if (task) {
      taskId = String(task.id || '')
      const rawStatus = String(task.status || '')
      const existingTeam = String(task.teamSettlementId || '')
      if (rawStatus === 'offset' && existingTeam && existingTeam !== header.id) {
        throw new TeamTailTxAbort('DEDUCTION_CONFLICT', { orderId: item.orderId })
      }

      if (rawStatus === 'pending') {
        await conn.query(
          `UPDATE prepay_refund_tasks
              SET status = 'offset', handledBy = ?, handledAt = NOW(),
                  teamSettlementId = ?, handledRemark = ?
            WHERE id = ? AND status = 'pending'`,
          [
            operator.name,
            header.id,
            `随团队尾款结算抵扣，关联团队尾款结算单 ${header.settlementNo}`,
            taskId,
          ]
        )
        taskStatus = 'offset'
        remark = `随团队尾款结算抵扣，关联团队尾款结算单 ${header.settlementNo}`
        closedCount += 1
      } else if (rawStatus === 'refunded') {
        taskStatus = 'refunded'
        remark = `应退任务已退款，剩余应扣随团队尾款结算单 ${header.settlementNo} 抵扣`
      } else if (rawStatus === 'offset') {
        taskStatus = 'offset'
        remark = `应退任务已随团队尾款结算单 ${header.settlementNo} 抵扣`
      } else {
        taskStatus = rawStatus || 'none'
        remark = `应退任务状态为 ${taskStatus}，随团队尾款结算单 ${header.settlementNo} 抵扣`
      }

      await conn.query(
        'UPDATE team_tail_settlement_items SET prepayRefundTaskId = ? WHERE id = ?',
        [taskId, item.id]
      )
    }

    try {
      await conn.query(
        `INSERT INTO team_tail_settlement_deduction_logs
          (id, teamSettlementId, orderId, deductionCents, prepayRefundTaskId,
           taskStatus, remark, operatorId, operatorName, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          `ttsdl_${randomUUID().replace(/-/g, '')}`,
          header.id,
          item.orderId,
          item.deductionCents,
          taskId,
          taskStatus,
          remark,
          operator.id,
          operator.name,
        ]
      )
    } catch (error) {
      // 唯一键 (teamSettlementId, orderId) 兜底幂等重放
      if (!isDuplicateKey(error)) throw error
    }
  }
  return closedCount
}

async function readTailSettlementTx(
  conn: TxConn,
  orderId: string
): Promise<TailSettlementTxRow | null> {
  const [rows] = await conn.query(
    `SELECT id, orderId, amountCents
       FROM commission_settlements
      WHERE orderId = ? AND settleStage = 'tail' AND reversalOfId = ''
      ORDER BY createdAt ASC, id ASC
      LIMIT 1
      FOR UPDATE`,
    [orderId]
  )
  return (rows as TailSettlementTxRow[])[0] || null
}

async function readTailActionsTx(conn: TxConn, settlementId: string): Promise<string[]> {
  const [rows] = await conn.query(
    `SELECT action FROM commission_settlement_operations
      WHERE settlementId = ?
      ORDER BY createdAt ASC, id ASC`,
    [settlementId]
  )
  return (rows as Array<{ action?: string }>).map((row) => String(row.action || ''))
}

async function readPrepaySettlementTx(
  conn: TxConn,
  orderId: string
): Promise<TailSettlementTxRow | null> {
  const [rows] = await conn.query(
    `SELECT id, orderId, amountCents
       FROM commission_settlements
      WHERE orderId = ? AND settleStage = 'prepay' AND reversalOfId = ''
      ORDER BY createdAt ASC, id ASC
      LIMIT 1
      FOR UPDATE`,
    [orderId]
  )
  return (rows as TailSettlementTxRow[])[0] || null
}

/**
 * 结清「未单独打款、已并入尾款」的预付流水。
 *
 * - 预付流水不存在：按并入金额补建（幂等键 prepay:{orderId}）；
 * - 已作废：写 restore 动作恢复后打款；
 * - 已打款/已冲正/已抵扣：说明快照生成后资金状态已变化，中止本次打款并要求重算，
 *   避免「预付 + 尾款」重复支付。
 */
async function settleRolledPrepayTx(
  conn: TxConn,
  input: {
    item: TeamTailSettlementItemRecord
    order: OrderPayeeTxRow
    amountCents: number
    completedAt: string
    header: TeamTailSettlementRecord
    operator: TeamTailSettlementOperator
  }
): Promise<
  { ok: true; settlementId: string; settled: boolean } | { ok: false; reason: PayFailureReason }
> {
  const remark = `预付未单独打款，随团队尾款结算单 ${input.header.settlementNo} 一并支付`
  const operatorFields = {
    adminId: input.operator.id,
    adminName: input.operator.name,
    operatorRole: input.operator.role || 'admin',
    ip: input.operator.ip || '',
    userAgent: input.operator.userAgent || '',
  }

  let prepay = await readPrepaySettlementTx(conn, input.item.orderId)
  let actions: string[] = []
  if (!prepay) {
    const snapshotId = await readSnapshotIdTx(conn, input.item.orderId)
    if (!snapshotId) return { ok: false, reason: 'SNAPSHOT_ITEM_INVALID' }
    const id = `cs_${randomUUID().replace(/-/g, '')}`
    try {
      await conn.query(
        `INSERT INTO commission_settlements
          (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
           reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
           payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
         VALUES (?, ?, '', ?, 'prepay', ?, ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
        [
          id,
          input.item.orderId,
          snapshotId,
          input.amountCents,
          toYuan(input.amountCents),
          input.order.userName || '',
          input.order.userPhone || '',
          input.order.fundAccount || '',
          input.order.productName || input.item.productNameSnapshot,
          `prepay:${input.item.orderId}`,
          input.operator.id,
        ]
      )
    } catch (error) {
      if (!isDuplicateKey(error)) throw error
      prepay = await readPrepaySettlementTx(conn, input.item.orderId)
      if (!prepay) return { ok: false, reason: 'SNAPSHOT_ITEM_INVALID' }
    }
    if (!prepay) prepay = { id, orderId: input.item.orderId, amountCents: input.amountCents }
  } else {
    actions = await readTailActionsTx(conn, prepay.id)
    const state = deriveStageState(actions)
    // 已打款说明快照生成后预付已被其他入口打掉；已冲正/抵扣说明资金已被收回或抵债。
    // 这些情况都不能再按「0 预付」支付，否则会重复出款，交由人工重算。
    if (state === 'paid' || state === 'reversed' || state === 'offset') {
      return { ok: false, reason: 'SNAPSHOT_ITEM_INVALID' }
    }
    if (state === 'canceled') {
      await insertOperationTx(conn, {
        settlementId: prepay.id,
        orderId: input.item.orderId,
        action: 'restore',
        amountCents: Number(prepay.amountCents) || 0,
        operator: operatorFields,
        remark,
      })
      actions = [...actions, 'restore']
    }
  }

  if ((Number(prepay.amountCents) || 0) !== input.amountCents) {
    return { ok: false, reason: 'SNAPSHOT_ITEM_INVALID' }
  }

  const paid = await applyMarkPaidTx(
    conn,
    prepay,
    actions,
    input.completedAt,
    toPaidInput(prepay.id, input.operator, remark)
  )
  if (!paid.ok) return { ok: false, reason: mapTailPaidFailure(paid.reason) }
  return { ok: true, settlementId: prepay.id, settled: paid.settled }
}

async function readSnapshotIdTx(conn: TxConn, orderId: string): Promise<string> {
  const [rows] = await conn.query(
    'SELECT id FROM commission_snapshots WHERE orderId = ? LIMIT 1',
    [orderId]
  )
  const row = (rows as Array<{ id?: string }>)[0]
  return String(row?.id || '')
}

/** 批次订单原本不会生成尾款流水，团队打款时补建并同事务置为已打款 */
async function insertTailSettlementTx(
  conn: TxConn,
  item: TeamTailSettlementItemRecord,
  order: OrderPayeeTxRow,
  snapshotId: string,
  operator: TeamTailSettlementOperator,
  amountCents: number
): Promise<TailSettlementTxRow> {
  const id = `cs_${randomUUID().replace(/-/g, '')}`
  try {
    await conn.query(
      `INSERT INTO commission_settlements
        (id, orderId, commissionId, snapshotId, settleStage, amountCents, amount, direction,
         reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
         payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
       VALUES (?, ?, '', ?, 'tail', ?, ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        item.orderId,
        snapshotId,
        amountCents,
        toYuan(amountCents),
        order.userName || '',
        order.userPhone || '',
        order.fundAccount || '',
        order.productName || item.productNameSnapshot,
        `tail:${item.orderId}`,
        operator.id,
      ]
    )
  } catch (error) {
    // 并发下另一事务已建同单尾款：整单中止，避免二次入账
    if (isDuplicateKey(error)) {
      throw new TeamTailTxAbort('TAIL_STATE_INVALID', { orderId: item.orderId })
    }
    throw error
  }
  return { id, orderId: item.orderId, amountCents }
}

function toPaidInput(
  settlementId: string,
  operator: TeamTailSettlementOperator,
  remark: string
) {
  return {
    settlementId,
    voucherId: '',
    remark,
    adminId: operator.id,
    adminName: operator.name,
    operatorRole: operator.role || 'admin',
    ip: operator.ip || '',
    userAgent: operator.userAgent || '',
  }
}

function mapTailPaidFailure(reason: string): PayFailureReason {
  return reason === 'ALREADY_PAID' ? 'TAIL_ALREADY_PAID' : 'TAIL_STATE_INVALID'
}

/**
 * 确认 draft 快照：
 * - 记录确认人/时间，之后禁止重算；
 * - 已确认/已结案幂等返回；已打款拒绝；
 * - 跨单校验同一订单不会出现在另一张已确认/已打款/已结案结算单；
 * - 净额为负写挂账说明；净额为 0 直接结案（no_payment），不打款；
 * - 驳回扣减统一在确认时结案（可支付单与挂账单一致）。
 */
export async function confirmTeamTailSettlement(params: {
  id: string
  remark: string
  carryoverMemo: string
  operator: TeamTailSettlementOperator
}): Promise<ConfirmTeamTailSettlementResult> {
  try {
    return await withTransaction(async (conn) => {
      const header = await readHeaderTx(conn, params.id)
      if (!header) return { ok: false as const, reason: 'NOT_FOUND' as const }
      if (header.status === TEAM_TAIL_SETTLEMENT_STATUS.PAID) {
        return { ok: false as const, reason: 'ALREADY_PAID' as const }
      }
      if (
        header.status === TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED ||
        header.status === TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT
      ) {
        return {
          ok: true as const,
          settlement: header,
          idempotent: true,
          closedDeductionCount: 0,
          closedAsNoPayment: header.status === TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT,
        }
      }
      if (header.status !== TEAM_TAIL_SETTLEMENT_STATUS.DRAFT) {
        return { ok: false as const, reason: 'NOT_DRAFT' as const }
      }

      // 尾款双重前置（§12.7）：确认阶段先做 fail-fast 预检，不替代打款时的二次校验
      const gate = await assertBatchPayoutReadyTx(conn, header.sourceBatchId)
      if (!gate.ok) {
        return {
          ok: false as const,
          reason: gate.reason,
          batchId: gate.batchId,
          batchNo: gate.batchNo,
          missingConditions: gate.missingConditions,
        }
      }

      const items = await readItemsTx(conn, header.id, true)
      const conflicts = await findOrderConflictsTx(
        conn,
        items.map((item) => item.orderId),
        header.id
      )
      if (conflicts.length > 0) {
        return { ok: false as const, reason: 'ORDER_CONFLICT' as const, conflicts }
      }

      const carryover =
        header.settlementDirection === 'carryover' || header.netAmountCents < 0
      const noPayment = !carryover && header.netAmountCents === 0
      const carryoverMemo = carryover
        ? params.carryoverMemo.trim() || TEAM_TAIL_DEFAULT_CARRYOVER_MEMO
        : ''
      const carryoverStatus = carryover ? TEAM_TAIL_CARRYOVER_STATUS.PENDING : ''
      const nextStatus = noPayment
        ? TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT
        : TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED

      // 驳回扣减统一在确认时结案，打款阶段不再处理
      const closedDeductionCount = await settleDeductionsTx(
        conn,
        header,
        items,
        params.operator
      )

      await conn.query(
        `UPDATE team_tail_settlements
            SET status = ?, confirmedBy = ?, confirmedAt = NOW(),
                carryoverMemo = ?, carryoverStatus = ?, remark = ?, updatedAt = NOW()
          WHERE id = ? AND status = 'draft'`,
        [nextStatus, params.operator.name, carryoverMemo, carryoverStatus, params.remark, header.id]
      )

      const updated = await readHeaderTx(conn, header.id)
      return {
        ok: true as const,
        settlement: updated || header,
        idempotent: false,
        closedDeductionCount,
        closedAsNoPayment: noPayment,
      }
    })
  } catch (error) {
    if (error instanceof TeamTailTxAbort) {
      if (error.reason === 'DEDUCTION_CONFLICT') {
        return { ok: false, reason: 'DEDUCTION_CONFLICT', ...error.details }
      }
      return { ok: false, reason: 'ORDER_CONFLICT', ...error.details }
    }
    throw error
  }
}

/**
 * 登记打款：
 * - 仅 confirmed 可打款，金额必须等于快照净额；
 * - 净额为 0 的结算单在确认时已结案（no_payment），不再走打款；
 * - 净额为负/挂账单禁止打款；
 * - 凭证必填：附件与流水号都要有；
 * - 已打款幂等返回，不二次入账；
 * - 为合格订单补/更新尾款流水并置为已打款；驳回扣减已在确认时结案。
 */
export async function payTeamTailSettlement(params: {
  id: string
  amountCents: number
  voucherId: string
  voucherNo: string
  remark: string
  operator: TeamTailSettlementOperator
}): Promise<PayTeamTailSettlementResult> {
  try {
    return await withTransaction(async (conn) => {
      const header = await readHeaderTx(conn, params.id)
      if (!header) return { ok: false as const, reason: 'NOT_FOUND' as const }
      if (header.status === TEAM_TAIL_SETTLEMENT_STATUS.PAID) {
        return {
          ok: true as const,
          settlement: header,
          alreadyPaid: true,
          paidOrderCount: 0,
          paidTailCents: 0,
          unsettledOrderCount: 0,
        }
      }
      if (header.status === TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT) {
        return { ok: false as const, reason: 'NO_PAYMENT_REQUIRED' as const }
      }
      if (header.status !== TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED) {
        return { ok: false as const, reason: 'NOT_CONFIRMED' as const }
      }
      // 尾款双重前置（§12.7）：确认后可能撤批/冲正，打款事务内必须再校验一次
      const gate = await assertBatchPayoutReadyTx(conn, header.sourceBatchId)
      if (!gate.ok) {
        return {
          ok: false as const,
          reason: gate.reason,
          batchId: gate.batchId,
          batchNo: gate.batchNo,
          missingConditions: gate.missingConditions,
        }
      }
      if (header.settlementDirection === 'carryover' || header.netAmountCents < 0) {
        return { ok: false as const, reason: 'CARRYOVER_NOT_PAYABLE' as const }
      }
      if (!params.voucherId || !params.voucherNo) {
        return { ok: false as const, reason: 'VOUCHER_REQUIRED' as const }
      }
      if (
        !Number.isInteger(params.amountCents) ||
        params.amountCents !== header.netAmountCents
      ) {
        return {
          ok: false as const,
          reason: 'AMOUNT_MISMATCH' as const,
          expectedNetAmountCents: header.netAmountCents,
        }
      }

      const items = await readItemsTx(conn, header.id, true)
      if (items.length === 0) {
        return { ok: false as const, reason: 'SNAPSHOT_ITEM_INVALID' as const }
      }

      const orderIds = [...new Set(items.map((item) => item.orderId).filter(Boolean))]
      const conflicts = await findOrderConflictsTx(conn, orderIds, header.id)
      if (conflicts.length > 0) {
        return { ok: false as const, reason: 'ORDER_CONFLICT' as const, conflicts }
      }

      const placeholders = orderIds.map(() => '?').join(',')
      const [orderRows] = await conn.query(
        `SELECT id, userName, userPhone, fundAccount, productName, optionLabel, completedAt
           FROM orders
          WHERE id IN (${placeholders}) AND deleted = 0
          FOR UPDATE`,
        orderIds
      )
      const orderMap = new Map<string, OrderPayeeTxRow>()
      for (const row of orderRows as OrderPayeeTxRow[]) orderMap.set(row.id, row)
      for (const orderId of orderIds) {
        if (!orderMap.has(orderId)) {
          return { ok: false as const, reason: 'ORDER_NOT_PAYABLE' as const, orderId }
        }
      }

      if (params.voucherId) {
        const [voucherRows] = await conn.query(
          `SELECT id FROM settlement_vouchers
            WHERE id = ? AND scope = ? AND itemId = ?
            LIMIT 1`,
          [params.voucherId, TEAM_TAIL_VOUCHER_SCOPE, header.id]
        )
        if (!(voucherRows as Array<{ id?: string }>)[0]?.id) {
          return { ok: false as const, reason: 'VOUCHER_NOT_FOUND' as const }
        }
      }

      let paidOrderCount = 0
      let paidTailCents = 0
      let unsettledOrderCount = 0
      for (const item of items) {
        if (item.kind !== 'qualified' || item.qualifiedTailCents <= 0) continue
        const order = orderMap.get(item.orderId)
        if (!order) {
          throw new TeamTailTxAbort('ORDER_NOT_PAYABLE', { orderId: item.orderId })
        }
        const completedAt = item.completedAtSnapshot || toDateTime(order.completedAt)
        // 未打款预付已并入尾款：本次尾款流水金额只覆盖快照尾款部分，预付部分单独结清
        const foldedPrepayCents = Math.max(Number(item.prepayRolledIntoTailCents) || 0, 0)
        const expectedTailCents = Math.max(item.qualifiedTailCents - foldedPrepayCents, 0)
        const tail = await readTailSettlementTx(conn, item.orderId)

        if (!tail) {
          if (item.paidTailDeductionCents > 0) {
            throw new TeamTailTxAbort('SNAPSHOT_ITEM_INVALID', { orderId: item.orderId })
          }
          if (foldedPrepayCents > 0) {
            const prepay = await settleRolledPrepayTx(conn, {
              item,
              order,
              amountCents: foldedPrepayCents,
              completedAt,
              header,
              operator: params.operator,
            })
            if (!prepay.ok) {
              throw new TeamTailTxAbort(prepay.reason, { orderId: item.orderId })
            }
            // 100% 预付的快照没有尾款流水，预付结清即本单结清
            if (expectedTailCents <= 0) {
              await conn.query(
                'UPDATE team_tail_settlement_items SET commissionSettlementId = ? WHERE id = ?',
                [prepay.settlementId, item.id]
              )
              paidOrderCount += 1
              paidTailCents += item.qualifiedTailCents
              continue
            }
          }
          const snapshotId = await readSnapshotIdTx(conn, item.orderId)
          if (!snapshotId) {
            throw new TeamTailTxAbort('SNAPSHOT_ITEM_INVALID', { orderId: item.orderId })
          }
          const created = await insertTailSettlementTx(
            conn,
            item,
            order,
            snapshotId,
            params.operator,
            expectedTailCents
          )
          const paid = await applyMarkPaidTx(
            conn,
            created,
            [],
            completedAt,
            toPaidInput(created.id, params.operator, params.remark)
          )
          if (!paid.ok) {
            throw new TeamTailTxAbort(mapTailPaidFailure(paid.reason), {
              orderId: item.orderId,
            })
          }
          if (!paid.settled) unsettledOrderCount += 1
          await conn.query(
            'UPDATE team_tail_settlement_items SET commissionSettlementId = ? WHERE id = ?',
            [created.id, item.id]
          )
          paidOrderCount += 1
          paidTailCents += item.qualifiedTailCents
          continue
        }

        const actions = await readTailActionsTx(conn, tail.id)
        const state = deriveStageState(actions)
        if (state === 'paid') {
          if (item.paidTailDeductionCents > 0) {
            // 尾款此前已逐单支付，但并入的预付仍需随本批结清，不能重复支付尾款。
            if (foldedPrepayCents > 0) {
              const prepay = await settleRolledPrepayTx(conn, {
                item,
                order,
                amountCents: foldedPrepayCents,
                completedAt,
                header,
                operator: params.operator,
              })
              if (!prepay.ok) {
                throw new TeamTailTxAbort(prepay.reason, { orderId: item.orderId })
              }
              if (!prepay.settled) unsettledOrderCount += 1
              paidOrderCount += 1
              paidTailCents += item.qualifiedTailCents
            }
            continue
          }
          throw new TeamTailTxAbort('TAIL_ALREADY_PAID', { orderId: item.orderId })
        }
        if (state !== 'pending') {
          throw new TeamTailTxAbort('TAIL_STATE_INVALID', { orderId: item.orderId })
        }
        if ((Number(tail.amountCents) || 0) !== expectedTailCents) {
          throw new TeamTailTxAbort('SNAPSHOT_ITEM_INVALID', { orderId: item.orderId })
        }
        if (foldedPrepayCents > 0) {
          const prepay = await settleRolledPrepayTx(conn, {
            item,
            order,
            amountCents: foldedPrepayCents,
            completedAt,
            header,
            operator: params.operator,
          })
          if (!prepay.ok) {
            throw new TeamTailTxAbort(prepay.reason, { orderId: item.orderId })
          }
        }

        const paid = await applyMarkPaidTx(
          conn,
          tail,
          actions,
          completedAt,
          toPaidInput(tail.id, params.operator, params.remark)
        )
        if (!paid.ok) {
          throw new TeamTailTxAbort(mapTailPaidFailure(paid.reason), {
            orderId: item.orderId,
          })
        }
        if (!paid.settled) unsettledOrderCount += 1
        await conn.query(
          'UPDATE team_tail_settlement_items SET commissionSettlementId = ? WHERE id = ?',
          [tail.id, item.id]
        )
        paidOrderCount += 1
        paidTailCents += item.qualifiedTailCents
      }

      await conn.query(
        `UPDATE team_tail_settlements
            SET status = 'paid', paidBy = ?, paidAt = NOW(), paidAmountCents = ?,
                voucherId = ?, voucherNo = ?, payRemark = ?, updatedAt = NOW()
          WHERE id = ? AND status = 'confirmed'`,
        [
          params.operator.name,
          params.amountCents,
          params.voucherId,
          params.voucherNo,
          params.remark,
          header.id,
        ]
      )

      if (unsettledOrderCount > 0) {
        logger.warn('[团队尾款] 打款成功但部分订单未回写 settled:', {
          settlementNo: header.settlementNo,
          unsettledOrderCount,
        })
      }

      const updated = await readHeaderTx(conn, header.id)
      return {
        ok: true as const,
        settlement: updated || header,
        alreadyPaid: false,
        paidOrderCount,
        paidTailCents,
        unsettledOrderCount,
      }
    })
  } catch (error) {
    if (error instanceof TeamTailTxAbort) {
      return { ok: false, reason: error.reason, ...error.details }
    }
    throw error
  }
}

/**
 * 确认/结案后退回 draft：
 * - 仅 confirmed / no_payment 可退回，已打款不可退；
 * - 必须填写原因，写入重算日志（含操作人/原因/前后净额）；
 * - 驳回扣减的结案结果保留作为审计，不自动反向。
 */
export async function reopenTeamTailSettlement(params: {
  id: string
  reason: string
  operator: TeamTailSettlementOperator
}): Promise<ReopenTeamTailSettlementResult> {
  return withTransaction(async (conn) => {
    const header = await readHeaderTx(conn, params.id)
    if (!header) return { ok: false as const, reason: 'NOT_FOUND' as const }
    if (
      header.status !== TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED &&
      header.status !== TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT
    ) {
      return { ok: false as const, reason: 'NOT_REOPENABLE' as const }
    }
    const reason = params.reason.trim()
    if (!reason) return { ok: false as const, reason: 'REASON_REQUIRED' as const }
    // 该单的挂账已被下一期抵扣：若退回重算会导致后续单 carryIn 悬空，直接拒绝
    if (header.carryoverUsedBySettlementId) {
      return { ok: false as const, reason: 'ALREADY_CARRIED_IN' as const }
    }

    await conn.query(
      `UPDATE team_tail_settlements
          SET status = 'draft', confirmedBy = '', confirmedAt = NULL,
              carryoverMemo = '', carryoverStatus = '', updatedAt = NOW()
        WHERE id = ? AND status IN ('confirmed', 'no_payment')`,
      [header.id]
    )

    await conn.query(
      `INSERT INTO team_tail_settlement_recalc_logs
        (id, teamSettlementId, beforeNetAmountCents, afterNetAmountCents, reason,
         operatorId, operatorName, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        `ttsr_${randomUUID().replace(/-/g, '')}`,
        header.id,
        header.netAmountCents,
        header.netAmountCents,
        `退回 draft：${reason}`,
        params.operator.id,
        params.operator.name,
      ]
    )

    const updated = await readHeaderTx(conn, header.id)
    return {
      ok: true as const,
      settlement: updated || { ...header, status: TEAM_TAIL_SETTLEMENT_STATUS.DRAFT },
    }
  })
}

/**
 * 调整单：
 * - 仅 draft/confirmed 可调，已打款/已结案拒绝；
 * - 调整净额并累计 adjustmentCents，记录前后金额与原因；
 * - confirmed 调整后回到 draft，必须重新确认；
 * - 挂账方向与 carryoverCents 随调整后净额重算。
 */
export async function adjustTeamTailSettlement(params: {
  id: string
  netAmountCents: number
  reason: string
  operator: TeamTailSettlementOperator
}): Promise<AdjustTeamTailSettlementResult> {
  return withTransaction(async (conn) => {
    const header = await readHeaderTx(conn, params.id)
    if (!header) return { ok: false as const, reason: 'NOT_FOUND' as const }
    if (
      header.status !== TEAM_TAIL_SETTLEMENT_STATUS.DRAFT &&
      header.status !== TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED
    ) {
      return { ok: false as const, reason: 'NOT_ADJUSTABLE' as const }
    }
    const reason = params.reason.trim()
    if (!reason) return { ok: false as const, reason: 'REASON_REQUIRED' as const }
    if (params.netAmountCents === header.netAmountCents) {
      return { ok: false as const, reason: 'NO_CHANGE' as const }
    }

    const adjustAmountCents = params.netAmountCents - header.netAmountCents
    const carryoverCents = params.netAmountCents < 0 ? -params.netAmountCents : 0
    const settlementDirection = params.netAmountCents < 0 ? 'carryover' : 'payable'
    const adjustmentId = `ttsa_${randomUUID().replace(/-/g, '')}`

    await conn.query(
      `UPDATE team_tail_settlements
          SET netAmountCents = ?, netAmount = ?, adjustmentCents = adjustmentCents + ?,
              settlementDirection = ?, carryoverCents = ?,
              status = 'draft', confirmedBy = '', confirmedAt = NULL,
              carryoverMemo = '', carryoverStatus = '', updatedAt = NOW()
        WHERE id = ? AND status IN ('draft', 'confirmed')`,
      [
        params.netAmountCents,
        toYuan(params.netAmountCents),
        adjustAmountCents,
        settlementDirection,
        carryoverCents,
        header.id,
      ]
    )

    await conn.query(
      `INSERT INTO team_tail_settlement_adjustments
        (id, teamSettlementId, beforeNetAmountCents, afterNetAmountCents,
         adjustAmountCents, reason, operatorId, operatorName, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        adjustmentId,
        header.id,
        header.netAmountCents,
        params.netAmountCents,
        adjustAmountCents,
        reason,
        params.operator.id,
        params.operator.name,
      ]
    )

    const updated = await readHeaderTx(conn, header.id)
    return {
      ok: true as const,
      settlement: updated || header,
      adjustment: {
        id: adjustmentId,
        teamSettlementId: header.id,
        beforeNetAmountCents: header.netAmountCents,
        afterNetAmountCents: params.netAmountCents,
        adjustAmountCents,
        reason,
        operatorId: params.operator.id,
        operatorName: params.operator.name,
        createdAt: '',
      },
    }
  })
}
