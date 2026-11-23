import { randomUUID } from 'node:crypto'
import { query, queryOne, withTransaction } from '../db.js'
import { formatMySQLDateTime } from './utils.js'
import { applyMarkPaidTx, deriveStageState } from './commissionSettlement.js'
import type { SettlementBatchRow, TxConn } from './settlement.js'
import type {
  TeamTailPreviewOrder,
  TeamTailPreviewResult,
  TeamTailPreviewTeam,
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

export const TEAM_TAIL_CALC_VERSION = 'v1'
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
      reason: 'NOT_FOUND' | 'ALREADY_PAID' | 'NOT_DRAFT' | 'ORDER_CONFLICT' | 'DEDUCTION_CONFLICT'
      conflicts?: TeamTailSettlementOrderConflict[]
    }

export type PayTeamTailSettlementResult =
  | {
      ok: true
      settlement: TeamTailSettlementRecord
      alreadyPaid: boolean
      paidOrderCount: number
      paidTailCents: number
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
        | 'VOUCHER_NOT_FOUND'
        | 'ORDER_NOT_PAYABLE'
        | 'DEDUCTION_CONFLICT'
      expectedNetAmountCents?: number
      conflicts?: TeamTailSettlementOrderConflict[]
      orderId?: string
    }

/** 确认后退回 draft：记录操作人与原因，允许重新生成/重算 */
export type ReopenTeamTailSettlementResult =
  | { ok: true; settlement: TeamTailSettlementRecord }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_REOPENABLE' | 'REASON_REQUIRED' }

/** 调整单：仅 draft/confirmed 可调，调整后回 draft 待重新确认 */
export type AdjustTeamTailSettlementResult =
  | { ok: true; settlement: TeamTailSettlementRecord; adjustment: TeamTailSettlementAdjustmentRecord }
  | { ok: false; reason: 'NOT_FOUND' | 'NOT_ADJUSTABLE' | 'REASON_REQUIRED' | 'NO_CHANGE' }

export interface GenerateTeamTailSettlementsResult {
  createdCount: number
  existingCount: number
  settlements: TeamTailSettlementRecord[]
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
  'adjustmentCents',
  'recalcCount',
] as const

const NUMBER_ITEM_KEYS = [
  'snapshotTailCents',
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
  'settlementDirection',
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
  'exceptionLabels',
  'createdAt',
] as const

function toNumber(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function toDateTime(value: unknown): string {
  if (!value) return ''
  if (value instanceof Date) return formatMySQLDateTime(value) || ''
  return String(value)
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

function buildSettlementNo(now: Date, index: number): string {
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(
    2,
    '0'
  )}${String(now.getSeconds()).padStart(2, '0')}`
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0')
  return `TTS${stamp}${String(index + 1).padStart(2, '0')}${suffix}`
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
        completedAtSnapshot: order.completedAt,
        snapshotTailCents: order.snapshotTailCents,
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
  return HEADER_COLUMNS.map((column) => header[column] ?? null)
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
 */
export async function generateTeamTailSettlementDrafts(params: {
  batch: SettlementBatchRow
  preview: TeamTailPreviewResult
  operator: TeamTailSettlementOperator
}): Promise<GenerateTeamTailSettlementsResult> {
  const drafts = buildTeamTailSettlementDrafts(params.preview, params.operator)
  const result = await withTransaction(async (conn) => {
    // 锁批次，避免同一批次并发生成时重复计算写入
    await conn.query('SELECT id FROM settlement_batches WHERE id = ? FOR UPDATE', [
      params.batch.id,
    ])
    let createdCount = 0
    let existingCount = 0
    for (const draft of drafts) {
      const [existingRows] = await conn.query(
        'SELECT id FROM team_tail_settlements WHERE sourceBatchId = ? AND teamKey = ? LIMIT 1',
        [params.batch.id, draft.header.teamKey]
      )
      if ((existingRows as unknown[]).length > 0) {
        existingCount += 1
        continue
      }
      try {
        await insertHeaderTx(conn, draft.header)
        await insertItemsTx(conn, draft.items)
        createdCount += 1
      } catch (error) {
        // 并发下另一个事务先插入：唯一键兜底，回读后计为已存在
        if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error
        existingCount += 1
      }
    }
    const settlements = await listByBatchTx(conn, params.batch.id)
    return { createdCount, existingCount, settlements }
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
  return {
    settlement,
    items: itemRows.map(mapItemRow),
    recalcLogs: logRows.map(mapRecalcLogRow),
    deductionLogs: deductionRows.map(mapDeductionLogRow),
    adjustments: adjustmentRows.map(mapAdjustmentRow),
    vouchers: await readTeamTailSettlementVouchers(id),
  }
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
  return rows.map((row) => ({
    id: String(row.id || ''),
    fileName: String(row.fileName || ''),
    fileUrl: String(row.fileUrl || ''),
    mime: String(row.mime || ''),
    size: toNumber(row.size),
    uploadedBy: String(row.uploadedBy || ''),
    uploadedAt: toDateTime(row.uploadedAt),
  }))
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
      adjustmentCents: 0,
      recalcCount: current.recalcCount + 1,
      lastRecalculatedBy: params.operator.name,
      lastRecalculatedAt: formatMySQLDateTime(new Date()) || '',
      updatedAt: formatMySQLDateTime(new Date()) || '',
    }

    await conn.query(
      `UPDATE team_tail_settlements SET
         orderCount = ?, qualifiedCount = ?, rejectedCount = ?, pendingCount = ?,
         exceptionCount = ?, qualifiedTailCents = ?, paidTailDeductionCents = ?,
         rejectedPaidPrepayCents = ?, rejectedPaidTailCents = ?, refundedCents = ?,
         reversalCents = ?, offsetRecoveredCents = ?, rejectedDeductionCents = ?,
         pendingTailCents = ?, netAmountCents = ?, settlementDirection = ?,
         carryoverCents = ?, adjustmentCents = 0, recalcCount = ?, lastRecalculatedBy = ?,
         lastRecalculatedAt = NOW(), updatedAt = NOW()
       WHERE id = ? AND status = ?`,
      [
        header.orderCount,
        header.qualifiedCount,
        header.rejectedCount,
        header.pendingCount,
        header.exceptionCount,
        header.qualifiedTailCents,
        header.paidTailDeductionCents,
        header.rejectedPaidPrepayCents,
        header.rejectedPaidTailCents,
        header.refundedCents,
        header.reversalCents,
        header.offsetRecoveredCents,
        header.rejectedDeductionCents,
        header.pendingTailCents,
        header.netAmountCents,
        header.settlementDirection,
        header.carryoverCents,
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
        completedAtSnapshot: order.completedAt,
        snapshotTailCents: order.snapshotTailCents,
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

/** 同一订单不能出现在两张已确认/已打款的团队结算单里 */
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
  operator: TeamTailSettlementOperator
): Promise<TailSettlementTxRow> {
  const id = `cs_${randomUUID().replace(/-/g, '')}`
  try {
    await conn.query(
      `INSERT INTO commission_settlements
        (id, orderId, commissionId, snapshotId, settleStage, amountCents, direction,
         reversalOfId, offsetOrderId, payeeNameSnapshot, payeePhoneSnapshot,
         payeeAccountSnapshot, productNameSnapshot, idempotencyKey, createdBy, createdAt)
       VALUES (?, ?, '', ?, 'tail', ?, 1, '', '', ?, ?, ?, ?, ?, ?, NOW())`,
      [
        id,
        item.orderId,
        snapshotId,
        item.qualifiedTailCents,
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
  return { id, orderId: item.orderId, amountCents: item.qualifiedTailCents }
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
        }
      }
      if (header.status === TEAM_TAIL_SETTLEMENT_STATUS.NO_PAYMENT) {
        return { ok: false as const, reason: 'NO_PAYMENT_REQUIRED' as const }
      }
      if (header.status !== TEAM_TAIL_SETTLEMENT_STATUS.CONFIRMED) {
        return { ok: false as const, reason: 'NOT_CONFIRMED' as const }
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
      for (const item of items) {
        if (item.kind !== 'qualified' || item.qualifiedTailCents <= 0) continue
        const order = orderMap.get(item.orderId)
        if (!order) {
          throw new TeamTailTxAbort('ORDER_NOT_PAYABLE', { orderId: item.orderId })
        }
        const completedAt = item.completedAtSnapshot || toDateTime(order.completedAt)
        const tail = await readTailSettlementTx(conn, item.orderId)

        if (!tail) {
          if (item.paidTailDeductionCents > 0) {
            throw new TeamTailTxAbort('SNAPSHOT_ITEM_INVALID', { orderId: item.orderId })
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
            params.operator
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
          // 快照已扣减的逐单尾款：只跳过，不再付一次
          if (item.paidTailDeductionCents > 0) continue
          throw new TeamTailTxAbort('TAIL_ALREADY_PAID', { orderId: item.orderId })
        }
        if (state !== 'pending') {
          throw new TeamTailTxAbort('TAIL_STATE_INVALID', { orderId: item.orderId })
        }
        if ((Number(tail.amountCents) || 0) !== item.qualifiedTailCents) {
          throw new TeamTailTxAbort('SNAPSHOT_ITEM_INVALID', { orderId: item.orderId })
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
        await conn.query(
          'UPDATE team_tail_settlement_items SET commissionSettlementId = ? WHERE id = ?',
          [tail.id, item.id]
        )
        paidOrderCount += 1
        paidTailCents += Number(tail.amountCents) || 0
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

      const updated = await readHeaderTx(conn, header.id)
      return {
        ok: true as const,
        settlement: updated || header,
        alreadyPaid: false,
        paidOrderCount,
        paidTailCents,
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
          SET netAmountCents = ?, adjustmentCents = adjustmentCents + ?,
              settlementDirection = ?, carryoverCents = ?,
              status = 'draft', confirmedBy = '', confirmedAt = NULL,
              carryoverMemo = '', carryoverStatus = '', updatedAt = NOW()
        WHERE id = ? AND status IN ('draft', 'confirmed')`,
      [
        params.netAmountCents,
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
