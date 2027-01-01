import { randomUUID } from 'node:crypto'
import { AppError, throwBadRequest, throwNotFound } from '@promo/shared'
import {
  adjustTeamTailSettlement,
  confirmTeamTailSettlement,
  formatCarryInSummary,
  generateTeamTailSettlementDrafts,
  insertSettlementVoucher,
  isCompoundOrderRow,
  listTeamTailSettlementItemsBySettlementIds,
  listTeamTailSettlementVouchersByIds,
  listTeamTailSettlementsByBatch,
  listTeamUserIdsBySettlementIds,
  payTeamTailSettlement,
  readCommissionSnapshotsForTeamTailExport,
  readCustomersByTeamUserIds,
  readOrdersForTeamTailExport,
  readSettlementBatch,
  readSettlementVoucher,
  readSettlementVoucherByHash,
  readTeamTailBackfillPreview,
  readTeamTailCarryoverHealth,
  readTeamTailPreviewWithCarryIn,
  readTeamTailSettlement,
  readTeamTailSettlementDetail,
  recalculateTeamTailSettlementDraft,
  reopenTeamTailSettlement,
  updateTeamTailSettlementVoucherId,
  type AdjustTeamTailSettlementResult,
  type ConfirmTeamTailSettlementResult,
  type CustomerRecord,
  type GenerateTeamTailSettlementsResult,
  type PayTeamTailSettlementResult,
  type ReopenTeamTailSettlementResult,
  type SettlementBatchRow,
  type TeamTailBackfillPreview,
  type TeamTailCarryoverHealthResult,
  type TeamTailPreviewResult,
  type TeamTailSettlementDetail,
  type TeamTailSettlementRecord,
} from '../../data/index.js'
import { BATCH_PAYOUT_GATE_MESSAGES } from '../../data/settlementPayoutGate.js'
import { toBeijingText } from '../../data/utils.js'
import { escapeCsvCell } from '../../utils/csv.js'
import { toTeamPaymentView } from '../../utils/dailyOrders.js'
import logger from '../../utils/logger.js'
import { toVoucherApiUrl } from '../../utils/settlementVoucherStorage.js'
import { buildPrepayBatchNo } from '../paymentBatchNo.js'
import { queueTeamTailPaidNotifications } from '../NotificationService.js'
import {
  BATCH_STATUS,
  MAX_TEAM_TAIL_BATCH,
  MAX_TEAM_TAIL_EXPORT_ROWS,
  assertAdmin,
  buildProductOptionText,
  centsToYuan,
  conflict,
  mapVoucher,
  type SettlementOperator,
  type UploadVoucherInput,
} from './shared.js'

/**
 * 为团队尾款结算单补充团队收款信息（脱敏摘要，只改展示字段）。
 * 关联口径：结算单订单的团队用户 ID（orders.userId）→ customers.teamUserId，
 * 不再按团队名匹配；读取失败不阻断列表，保持「未返回」语义。
 */
async function attachTeamPaymentSummary(
  records: TeamTailSettlementRecord[]
): Promise<TeamTailSettlementRecord[]> {
  if (records.length === 0) return records
  try {
    const teamUserIdsBySettlement = await listTeamUserIdsBySettlementIds(
      records.map((record) => record.id)
    )
    const cards = await readCustomersByTeamUserIds(
      Array.from(teamUserIdsBySettlement.values()).flat()
    )
    const byTeamUser = new Map<string, CustomerRecord>()
    for (const card of cards) {
      if (card.teamUserId && !byTeamUser.has(card.teamUserId)) {
        byTeamUser.set(card.teamUserId, card)
      }
    }
    return records.map((record) => {
      const card = (teamUserIdsBySettlement.get(record.id) || [])
        .map((teamUserId) => byTeamUser.get(teamUserId))
        .find(Boolean)
      return { ...record, teamPayment: card ? toTeamPaymentView(card) : null }
    })
  } catch (error) {
    logger.warn('[团队尾款] 读取团队收款信息失败，本次不展示收款方式', {
      error,
      count: records.length,
    })
    return records
  }
}

/** 批量处理中把单笔错误归一成可回报的 code/message */
function describeTeamTailError(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) {
    const reason =
      error.details && typeof error.details.reason === 'string' ? error.details.reason : ''
    return { code: reason || String(error.code), message: error.message }
  }
  return {
    code: 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : '处理失败',
  }
}

function skippedTeamTail(
  settlement: TeamTailSettlementRecord,
  reason: string,
  message: string
): Record<string, unknown> {
  return {
    id: settlement.id,
    settlementNo: settlement.settlementNo,
    ok: true,
    outcome: 'skipped',
    reason,
    message,
  }
}

function summarizeTeamTailBatch(
  results: Array<Record<string, unknown>>
): Record<string, number> {
  const summary = {
    total: results.length,
    confirmed: 0,
    closed: 0,
    paid: 0,
    alreadyPaid: 0,
    skipped: 0,
    failed: 0,
  }
  for (const row of results) {
    const outcome = String(row.outcome || '')
    if (outcome === 'confirmed') summary.confirmed += 1
    else if (outcome === 'closed_no_payment' || outcome === 'closed') summary.closed += 1
    else if (outcome === 'paid') summary.paid += 1
    else if (outcome === 'already_paid') summary.alreadyPaid += 1
    else if (outcome === 'skipped') summary.skipped += 1
    else summary.failed += 1
  }
  return summary
}

/** 尾款双重前置（§12.7）拦截原因 */
type PayoutGateReason = 'BATCH_MISSING' | 'BATCH_NOT_REVIEWED' | 'BATCH_FUNDING_NOT_CONFIRMED'

type PayoutGateFailure = {
  batchId?: string
  batchNo?: string
  missingConditions?: Array<'REVIEW' | 'FUNDING'>
}

function payoutGateConflict(reason: PayoutGateReason, failure: PayoutGateFailure): never {
  return conflict(reason, BATCH_PAYOUT_GATE_MESSAGES[reason], {
    batchId: failure.batchId || '',
    batchNo: failure.batchNo || '',
    missingConditions: failure.missingConditions || [],
  })
}

type ConfirmFailure = Extract<ConfirmTeamTailSettlementResult, { ok: false }>
type PayFailure = Extract<PayTeamTailSettlementResult, { ok: false }>

const CONFIRM_FALLBACK = 'TEAM_SETTLEMENT_CONFIRM_FAILED'

/** 确认失败原因 → 对外错误码/文案（与拆分前逐 case 一致） */
const CONFIRM_FAILURES: Record<string, (failure: ConfirmFailure) => never> = {
  NOT_FOUND: () => throwNotFound('团队尾款结算单不存在'),
  ALREADY_PAID: () => conflict('TEAM_SETTLEMENT_PAID', '该结算单已打款，不能再次确认'),
  NOT_DRAFT: () => conflict('TEAM_SETTLEMENT_NOT_DRAFT', '仅 draft 状态的团队尾款结算单可确认'),
  DEDUCTION_CONFLICT: () =>
    conflict(
      'TEAM_SETTLEMENT_DEDUCTION_CONFLICT',
      '驳回扣减对应的应退任务已被其他结算单结案'
    ),
  ORDER_CONFLICT: (failure) =>
    conflict('TEAM_SETTLEMENT_ORDER_CONFLICT', '订单已在其他已确认/已打款的团队结算单中', {
      conflicts: failure.conflicts || [],
    }),
  BATCH_MISSING: (failure) => payoutGateConflict('BATCH_MISSING', failure),
  BATCH_NOT_REVIEWED: (failure) => payoutGateConflict('BATCH_NOT_REVIEWED', failure),
  BATCH_FUNDING_NOT_CONFIRMED: (failure) =>
    payoutGateConflict('BATCH_FUNDING_NOT_CONFIRMED', failure),
  [CONFIRM_FALLBACK]: () =>
    conflict(CONFIRM_FALLBACK, '确认团队尾款结算单失败，请稍后重试'),
}

const PAY_FALLBACK = 'TEAM_SETTLEMENT_PAY_FAILED'

/** 打款失败原因 → 对外错误码/文案（与拆分前逐 case 一致） */
const PAY_FAILURES: Record<string, (failure: PayFailure) => never> = {
  NOT_FOUND: () => throwNotFound('团队尾款结算单不存在'),
  NOT_CONFIRMED: () => conflict('TEAM_SETTLEMENT_NOT_CONFIRMED', '请先确认快照后再打款'),
  BATCH_MISSING: (failure) => payoutGateConflict('BATCH_MISSING', failure),
  BATCH_NOT_REVIEWED: (failure) => payoutGateConflict('BATCH_NOT_REVIEWED', failure),
  BATCH_FUNDING_NOT_CONFIRMED: (failure) =>
    payoutGateConflict('BATCH_FUNDING_NOT_CONFIRMED', failure),
  NO_PAYMENT_REQUIRED: () =>
    conflict('TEAM_SETTLEMENT_NO_PAYMENT', '净额为 0，确认后已直接结案，无需打款'),
  CARRYOVER_NOT_PAYABLE: () =>
    conflict('TEAM_SETTLEMENT_CARRYOVER', '净额为负的结算单走挂账，不允许打款'),
  VOUCHER_REQUIRED: () => throwBadRequest('打款凭证与打款流水号均为必填'),
  AMOUNT_MISMATCH: (failure) =>
    conflict(
      'TEAM_SETTLEMENT_AMOUNT_MISMATCH',
      '打款金额必须等于快照净额，不支持部分打款',
      { expectedNetAmountCents: failure.expectedNetAmountCents }
    ),
  ORDER_CONFLICT: (failure) =>
    conflict('TEAM_SETTLEMENT_ORDER_CONFLICT', '订单已在其他已确认/已打款的团队结算单中', {
      conflicts: failure.conflicts || [],
    }),
  SNAPSHOT_ITEM_INVALID: () =>
    conflict(
      'TEAM_SETTLEMENT_SNAPSHOT_INVALID',
      '快照明细与当前佣金数据不一致，请人工核对'
    ),
  TAIL_ALREADY_PAID: (failure) =>
    conflict(
      'TEAM_SETTLEMENT_TAIL_PAID',
      '逐单尾款已打款但快照未扣减，请先核对后重新生成',
      { orderId: failure.orderId }
    ),
  TAIL_STATE_INVALID: (failure) =>
    conflict('TEAM_SETTLEMENT_TAIL_STATE', '尾款流水状态不支持团队打款', {
      orderId: failure.orderId,
    }),
  VOUCHER_NOT_FOUND: () => throwBadRequest('打款凭证不存在或不属于当前结算单'),
  ORDER_NOT_PAYABLE: (failure) =>
    conflict('TEAM_SETTLEMENT_ORDER_NOT_PAYABLE', '订单已删除或不存在，无法打款', {
      orderId: failure.orderId,
    }),
  DEDUCTION_CONFLICT: () =>
    conflict(
      'TEAM_SETTLEMENT_DEDUCTION_CONFLICT',
      '驳回扣减对应的应退任务已被其他结算单结案'
    ),
  [PAY_FALLBACK]: () =>
    conflict(PAY_FALLBACK, '团队尾款打款登记失败，请稍后重试'),
}

type TeamTailExportItem = Awaited<
  ReturnType<typeof listTeamTailSettlementItemsBySettlementIds>
>[number]
type TeamTailExportOrder = Awaited<ReturnType<typeof readOrdersForTeamTailExport>>[number]

/** 订单级导出：金额列取自快照，客户信息回查订单表 */
interface TeamTailExportBucket {
  orderRows: string[][]
  orderCount: number
  qualifiedCount: number
  rejectedCount: number
  pendingCount: number
  exceptionCount: number
  productPrice: number
  prepayCents: number
  tailCents: number
  paidPrepayCents: number
  paidTailCents: number
  refundedCents: number
  offsetRecoveredCents: number
  deductionCents: number
  netCents: number
}

function emptyTeamTailBucket(): TeamTailExportBucket {
  return {
    orderRows: [],
    orderCount: 0,
    qualifiedCount: 0,
    rejectedCount: 0,
    pendingCount: 0,
    exceptionCount: 0,
    productPrice: 0,
    prepayCents: 0,
    tailCents: 0,
    paidPrepayCents: 0,
    paidTailCents: 0,
    refundedCents: 0,
    offsetRecoveredCents: 0,
    deductionCents: 0,
    netCents: 0,
  }
}

function yuanFromCents(cents: number | string | null | undefined): string {
  return centsToYuan(Number(cents) || 0)
}

function yuanFromDecimal(value: number | string | null | undefined): string {
  const amount = Number(value)
  return Number.isFinite(amount) ? amount.toFixed(2) : ''
}

/** 导出用手机号脱敏：取不到完整号码时输出 '-' */
function exportMaskPhone(phone?: string): string {
  const value = String(phone || '')
  if (value.length < 7) return '-'
  return `${value.slice(0, 3)}****${value.slice(-4)}`
}

function kindText(kind: string): string {
  if (kind === 'qualified') return '合格'
  if (kind === 'rejected') return '驳回'
  if (kind === 'pending') return '未到期'
  if (kind === 'exception') return '异常'
  return kind
}

function parseExceptionLabels(value: string): string[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [value]
  } catch {
    return [value]
  }
}

function statusText(status: string): string {
  if (status === 'confirmed') return '已确认'
  if (status === 'paid') return '已打款'
  if (status === 'no_payment') return '无需打款'
  return '待确认'
}

/** 备注列：异常标签 + 预付并入尾款留痕 + 订单缺失/删除提示 */
function buildTeamTailItemRemarks(
  item: TeamTailExportItem,
  order?: TeamTailExportOrder
): string {
  const remarks = parseExceptionLabels(item.exceptionLabels)
  // 留痕：预付未打款、全额并入尾款结算的订单，避免与「漏算预付」混淆
  if (Number(item.prepayRolledIntoTailCents) > 0) {
    remarks.push(`未付预付并入尾款 ${yuanFromCents(item.prepayRolledIntoTailCents)}`)
  }
  if (!order) remarks.push('订单数据缺失')
  else if (Number(order.deleted) === 1) remarks.push('订单已删除')
  return remarks.join('、')
}

/** 逐单行：财务列取快照，客户/订单列回查订单，复合码订单附带券商备注 */
function buildTeamTailItemRow(params: {
  batchNo: string
  settlement: TeamTailSettlementRecord
  item: TeamTailExportItem
  order?: TeamTailExportOrder
  prepayCents: number
}): { row: string[]; orderPrice: number } {
  const { batchNo, settlement, item, order, prepayCents } = params
  const productName = item.productNameSnapshot || order?.productName || ''
  const optionLabel = String(order?.optionLabel || '').trim()
  const productText = buildProductOptionText(productName, optionLabel)
  const row = [
    batchNo,
    settlement.settlementNo,
    item.teamNameSnapshot || settlement.teamNameSnapshot,
    item.orderId,
    productText,
    order?.userName || '',
    exportMaskPhone(order?.userPhone),
    toBeijingText(order?.createdAt),
    toBeijingText(item.completedAtSnapshot),
    kindText(item.kind),
    order?.rejectReason || '',
    yuanFromDecimal(order?.productPrice),
    yuanFromCents(prepayCents),
    yuanFromCents(item.snapshotTailCents),
    yuanFromCents(item.paidPrepayCents),
    yuanFromCents(item.paidTailDeductionCents),
    yuanFromCents(item.refundedCents),
    yuanFromCents(item.offsetRecoveredCents),
    yuanFromCents(item.deductionCents),
    yuanFromCents(item.netCents),
    buildTeamTailItemRemarks(item, order),
    isCompoundOrderRow(order) ? String(order?.remark || '').trim() : '',
  ]
  return { row, orderPrice: Number(order?.productPrice) || 0 }
}

/** 累计单行到团队/全批小计 */
function accumulateTeamTailBucket(
  bucket: TeamTailExportBucket,
  row: string[],
  item: TeamTailExportItem,
  orderPrice: number,
  prepayCents: number
): void {
  bucket.orderRows.push(row)
  bucket.orderCount += 1
  if (item.kind === 'qualified') bucket.qualifiedCount += 1
  else if (item.kind === 'rejected') bucket.rejectedCount += 1
  else if (item.kind === 'pending') bucket.pendingCount += 1
  else bucket.exceptionCount += 1
  bucket.productPrice += orderPrice
  bucket.prepayCents += prepayCents
  bucket.tailCents += Number(item.snapshotTailCents) || 0
  bucket.paidPrepayCents += Number(item.paidPrepayCents) || 0
  bucket.paidTailCents += Number(item.paidTailDeductionCents) || 0
  bucket.refundedCents += Number(item.refundedCents) || 0
  bucket.offsetRecoveredCents += Number(item.offsetRecoveredCents) || 0
  bucket.deductionCents += Number(item.deductionCents) || 0
  bucket.netCents += Number(item.netCents) || 0
}

/** 团队小计/全批合计行 */
function buildTeamTailSumRow(
  bucket: TeamTailExportBucket,
  cells: { batchNo: string; settlementNo: string; team: string; anchor: string; remark: string }
): string[] {
  return [
    cells.batchNo,
    cells.settlementNo,
    cells.team,
    cells.anchor,
    `共 ${bucket.orderCount} 单`,
    '',
    '',
    '',
    '',
    `合格 ${bucket.qualifiedCount} / 驳回 ${bucket.rejectedCount} / 未到期 ${bucket.pendingCount} / 异常 ${bucket.exceptionCount}`,
    '',
    yuanFromDecimal(bucket.productPrice),
    yuanFromCents(bucket.prepayCents),
    yuanFromCents(bucket.tailCents),
    yuanFromCents(bucket.paidPrepayCents),
    yuanFromCents(bucket.paidTailCents),
    yuanFromCents(bucket.refundedCents),
    yuanFromCents(bucket.offsetRecoveredCents),
    yuanFromCents(bucket.deductionCents),
    yuanFromCents(bucket.netCents),
    cells.remark,
    '',
  ]
}

/** 团队小计的备注：结算状态 + 明细净额与快照净额的对账结论 */
function buildTeamTailSubtotalRemark(
  bucket: TeamTailExportBucket,
  settlement: TeamTailSettlementRecord
): string {
  const snapshotNetCents = Number(settlement.netAmountCents) || 0
  const adjustmentCents = Number(settlement.adjustmentCents) || 0
  const carryInCents = Number(settlement.carryInCents) || 0
  const computedNetCents = bucket.netCents + adjustmentCents - carryInCents
  const balanced = computedNetCents === snapshotNetCents
  return [
    `结算状态 ${statusText(settlement.status)}`,
    `明细净额 ${centsToYuan(bucket.netCents)}`,
    `快照净额 ${centsToYuan(snapshotNetCents)}`,
    `调整 ${centsToYuan(adjustmentCents)}`,
    `抵扣往期 ${centsToYuan(carryInCents)}`,
    `实付 ${centsToYuan(Number(settlement.paidAmountCents) || 0)}`,
    `校验${balanced ? '通过' : `不一致（快照为 ${centsToYuan(snapshotNetCents)}）`}（明细 ${centsToYuan(bucket.netCents)} + 调整 ${centsToYuan(adjustmentCents)} - 抵扣往期 ${centsToYuan(carryInCents)} = ${centsToYuan(computedNetCents)}）`,
  ].join('；')
}

/**
 * 团队尾款侧：预览 / 生成 / 重算 / 确认 / 打款 / 退回 / 调整 / 批量 / 导出 / 凭证。
 * 仅平台管理员可操作，前置校验链与错误码保持拆分前逐字一致。
 */
export class TeamTailSettlement {
  /**
   * 团队尾款预览（P0）：只读聚合，不落库。
   * 仅复核通过（completed）的经理结算批次可用；历史 legacy 批次不参与。
   */
  async getTeamTailPreview(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailPreviewResult> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    this.assertTeamTailPreviewable(batch)
    return readTeamTailPreviewWithCarryIn(batch)
  }

  /**
   * 历史批次补生成 dry-run：逐团队给出将新建/跳过与异常原因，不写库。
   * 确认后再调用 generateTeamTailSettlements，已存在团队自动跳过。
   */
  async getTeamTailBackfillPreview(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailBackfillPreview> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    this.assertTeamTailPreviewable(batch)
    return readTeamTailBackfillPreview(batch)
  }

  /**
   * 团队尾款只读体检：批次内结算单若存在同团队更早 pending 挂账但 carryInCents=0，
   * 返回告警供人工判断。不写库、不自动回填已确认/已打款单据。
   */
  async getTeamTailCarryoverHealth(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailCarryoverHealthResult> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    this.assertTeamTailPreviewable(batch)
    return readTeamTailCarryoverHealth(batch)
  }

  private assertTeamTailPreviewable(batch: SettlementBatchRow): void {
    if (batch.status !== BATCH_STATUS.COMPLETED) {
      conflict('BATCH_NOT_COMPLETED', '仅复核通过的批次可查看团队尾款预览', {
        status: batch.status,
      })
    }
    if (batch.settleMode !== 'manager_only') {
      conflict('LEGACY_BATCH_READONLY', '历史团队结算批次仅作归档，不参与团队尾款预览')
    }
  }

  /**
   * 导出团队尾款预览 CSV：字段与预览一致，不含渠道、经理、手机号、收款账号等内部信息。
   * 负数净额按「挂账结转」输出金额，不截断为 0。
   */
  async exportTeamTailPreviewCsv(
    batchId: string,
    operator: SettlementOperator
  ): Promise<string> {
    const preview = await this.getTeamTailPreview(batchId, operator)
    const header = [
      '批次号',
      '团队',
      '订单数',
      '合格单数',
      '合格单尾款(元)',
      '未付预付并入尾款(元)',
      '已付尾款扣减(元)',
      '驳回单数',
      '驳回单已付预付(元)',
      '已退款(元)',
      '抵扣回收(元)',
      '驳回单扣减(元)',
      '未到期笔数',
      '异常笔数',
      '抵扣挂账(元)',
      '挂账来源',
      '净额(元)',
      '结算方向',
    ]
    const directionText = (value: 'payable' | 'carryover'): string =>
      value === 'carryover' ? '挂账结转' : '应付团队'
    const lines = preview.teams.map((team) =>
      [
        preview.batch.batchNo,
        team.teamName,
        team.orderCount,
        team.qualifiedCount,
        centsToYuan(team.qualifiedTailCents),
        centsToYuan(team.prepayRolledIntoTailCents),
        centsToYuan(team.paidTailDeductionCents),
        team.rejectedCount,
        centsToYuan(team.rejectedPaidPrepayCents),
        centsToYuan(team.refundedCents),
        centsToYuan(team.offsetRecoveredCents),
        centsToYuan(team.rejectedDeductionCents),
        team.pendingCount,
        team.exceptionCount,
        centsToYuan(team.carryInCents),
        formatCarryInSummary(team.carryInSources),
        centsToYuan(team.netAmountCents),
        directionText(team.settlementDirection),
      ]
        .map(escapeCsvCell)
        .join(',')
    )
    const totalLine = [
      preview.batch.batchNo,
      '合计',
      preview.totals.orderCount,
      preview.totals.qualifiedCount,
      centsToYuan(preview.totals.qualifiedTailCents),
      centsToYuan(preview.totals.prepayRolledIntoTailCents),
      centsToYuan(preview.totals.paidTailDeductionCents),
      preview.totals.rejectedCount,
      centsToYuan(preview.totals.rejectedPaidPrepayCents),
      centsToYuan(preview.totals.refundedCents),
      centsToYuan(preview.totals.offsetRecoveredCents),
      centsToYuan(preview.totals.rejectedDeductionCents),
      preview.totals.pendingCount,
      preview.totals.exceptionCount,
      centsToYuan(preview.totals.carryInCents),
      '',
      centsToYuan(preview.totals.netAmountCents),
      '',
    ]
      .map(escapeCsvCell)
      .join(',')
    return `\uFEFF${header.map(escapeCsvCell).join(',')}\n${[...lines, totalLine].join('\n')}\n`
  }

  /**
   * 生成团队尾款 draft 快照（P1）：把预览结果固化，不落任何订单/佣金/资金状态。
   * 同批次同团队重复生成返回已有快照。
   */
  async generateTeamTailSettlements(
    batchId: string,
    operator: SettlementOperator
  ): Promise<GenerateTeamTailSettlementsResult> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    this.assertTeamTailPreviewable(batch)
    const preview = await readTeamTailPreviewWithCarryIn(batch)
    return generateTeamTailSettlementDrafts({
      batch,
      preview,
      operator: { id: operator.id, name: operator.name || operator.id },
    })
  }

  /** 批次下已生成的团队尾款快照（仅管理员） */
  async listTeamTailSettlements(
    batchId: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementRecord[]> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    const records = await listTeamTailSettlementsByBatch(batchId)
    const voucherMap = await listTeamTailSettlementVouchersByIds(records.map((row) => row.id))
    const withVouchers = records.map((row) => ({
      ...row,
      vouchers: voucherMap.get(row.id) || [],
    }))
    return attachTeamPaymentSummary(withVouchers)
  }

  /** 团队尾款快照详情（单头 + 逐单明细 + 重算日志） */
  async getTeamTailSettlementDetail(
    id: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementDetail> {
    assertAdmin(operator)
    const detail = await readTeamTailSettlementDetail(id)
    if (!detail) throwNotFound('团队尾款结算单不存在')
    return detail
  }

  /**
   * 重算 draft 快照：仅 draft 可重算，重算写日志并累加次数。
   * confirmed 之后（后续阶段）一律拒绝。
   */
  async recalculateTeamTailSettlement(
    id: string,
    reason: string,
    operator: SettlementOperator
  ): Promise<TeamTailSettlementRecord> {
    assertAdmin(operator)
    const existing = await readTeamTailSettlement(id)
    if (!existing) throwNotFound('团队尾款结算单不存在')
    const batch = await readSettlementBatch(existing.sourceBatchId)
    if (!batch) throwNotFound('结算批次不存在')
    this.assertTeamTailPreviewable(batch)
    const preview = await readTeamTailPreviewWithCarryIn(batch)
    const team = preview.teams.find((item) => item.teamKey === existing.teamKey)
    if (!team) {
      conflict('TEAM_NOT_FOUND_IN_PREVIEW', '该团队在当前批次中已无成员，无法重算')
    }
    const result = await recalculateTeamTailSettlementDraft({
      id,
      team,
      orders: preview.orders,
      operator: { id: operator.id, name: operator.name || operator.id },
      reason: String(reason || '').trim() || '手动重算',
      periodAt: batch.fundingConfirmedAt || batch.completedAt || batch.createdAt || '',
    })
    if (!result.ok) {
      if (result.reason === 'NOT_FOUND') throwNotFound('团队尾款结算单不存在')
      if (result.reason === 'NOT_DRAFT') {
        conflict('TEAM_SETTLEMENT_NOT_DRAFT', '仅 draft 状态的团队尾款结算单可重算')
      }
      conflict('TEAM_NOT_FOUND_IN_PREVIEW', '该团队在当前批次中已无成员，无法重算')
    }
    return result.settlement
  }

  /**
   * 确认 draft 快照（P2）：记录确认人/时间，之后禁止重算。
   * 确认前做一次漂移校验，避免确认过期快照导致重复打款。
   */
  async confirmTeamTailSettlement(
    id: string,
    input: { remark?: string; carryoverMemo?: string },
    operator: SettlementOperator
  ): Promise<Extract<ConfirmTeamTailSettlementResult, { ok: true }>> {
    assertAdmin(operator)
    const detail = await readTeamTailSettlementDetail(id)
    if (!detail) throwNotFound('团队尾款结算单不存在')
    const existing = detail.settlement

    if (existing.status === 'draft') {
      const batch = await readSettlementBatch(existing.sourceBatchId)
      if (!batch) throwNotFound('结算批次不存在')
      this.assertTeamTailPreviewable(batch)
      const preview = await readTeamTailPreviewWithCarryIn(batch)
      const team = preview.teams.find((item) => item.teamKey === existing.teamKey)
      if (!team) {
        conflict('TEAM_NOT_FOUND_IN_PREVIEW', '该团队在当前批次中已无成员，无法确认')
      }
      this.assertTeamTailSnapshotFresh(existing, detail.items, team, preview.orders)
    }

    const result = await confirmTeamTailSettlement({
      id,
      remark: String(input.remark || '').trim().slice(0, 500),
      carryoverMemo: String(input.carryoverMemo || '').trim().slice(0, 500),
      operator: { id: operator.id, name: operator.name || operator.id, role: operator.role },
    })
    if (!result.ok) {
      // 尾款双重前置（§12.7）：确认阶段只做预检提示，打款时还会再校验一次
      const raiseFailure = CONFIRM_FAILURES[result.reason] || CONFIRM_FAILURES[CONFIRM_FALLBACK]
      return raiseFailure(result)
    }
    return result
  }

  /**
   * 登记团队尾款打款（P2）：金额必须等于快照净额；挂账单禁止打款。
   * 同一事务内回写订单尾款流水、结案驳回扣减；重复调用返回已打款。
   */
  async payTeamTailSettlement(
    id: string,
    input: { amountCents: number; voucherId?: string; voucherNo?: string; remark?: string },
    operator: SettlementOperator
  ): Promise<Extract<PayTeamTailSettlementResult, { ok: true }>> {
    assertAdmin(operator)
    const amountCents = Number(input.amountCents)
    if (!Number.isInteger(amountCents) || amountCents < 0) {
      throwBadRequest('打款金额必须为不小于 0 的整数分')
    }

    const result = await payTeamTailSettlement({
      id,
      amountCents,
      voucherId: String(input.voucherId || '').trim(),
      voucherNo: String(input.voucherNo || '').trim().slice(0, 100),
      remark: String(input.remark || '').trim().slice(0, 500),
      operator: { id: operator.id, name: operator.name || operator.id, role: operator.role },
    })
    if (!result.ok) {
      // 尾款双重前置（§12.7）：打款事务内二次校验后的拦截
      const raiseFailure = PAY_FAILURES[result.reason] || PAY_FAILURES[PAY_FALLBACK]
      return raiseFailure(result)
    }

    // 打款已提交：异步给本单涉及的订单收款人写通知（已打款幂等返回不重复通知）
    if (!result.alreadyPaid && result.paidOrderCount > 0) {
      queueTeamTailPaidNotifications(id, {
        prepayBatchNo: buildPrepayBatchNo({
          paidAt: new Date(),
          mode: 'team',
          operatorId: operator.id,
          teamSettlementId: id,
        }),
      })
    }
    return result
  }

  /**
   * 确认/结案后退回 draft（P2）：必须填写原因，记录操作人与原因，允许重新生成/重算。
   */
  async reopenTeamTailSettlement(
    id: string,
    input: { reason: string },
    operator: SettlementOperator
  ): Promise<Extract<ReopenTeamTailSettlementResult, { ok: true }>> {
    assertAdmin(operator)
    const reason = String(input.reason || '').trim().slice(0, 500)
    if (!reason) throwBadRequest('请填写退回 draft 的原因')

    const result = await reopenTeamTailSettlement({
      id,
      reason,
      operator: { id: operator.id, name: operator.name || operator.id, role: operator.role },
    })
    if (!result.ok) {
      switch (result.reason) {
        case 'NOT_FOUND':
          return throwNotFound('团队尾款结算单不存在')
        case 'NOT_REOPENABLE':
          return conflict(
            'TEAM_SETTLEMENT_NOT_REOPENABLE',
            '仅已确认或无需打款的结算单可退回 draft'
          )
        case 'REASON_REQUIRED':
          return throwBadRequest('请填写退回 draft 的原因')
        case 'ALREADY_CARRIED_IN':
          return conflict(
            'TEAM_SETTLEMENT_ALREADY_CARRIED_IN',
            '该单的挂账已被下一期结算单抵扣，不能退回 draft；请先处理下一期结算单'
          )
        default:
          return conflict('TEAM_SETTLEMENT_REOPEN_FAILED', '退回 draft 失败，请稍后重试')
      }
    }
    return result
  }

  /**
   * 调整单（P3）：仅 draft/confirmed 可调；confirmed 调整后回 draft 必须重新确认。
   */
  async adjustTeamTailSettlement(
    id: string,
    input: { netAmountCents: number; reason: string },
    operator: SettlementOperator
  ): Promise<Extract<AdjustTeamTailSettlementResult, { ok: true }>> {
    assertAdmin(operator)
    if (!Number.isSafeInteger(input.netAmountCents)) {
      throwBadRequest('调整后净额必须为整数分')
    }
    const reason = String(input.reason || '').trim().slice(0, 500)
    if (!reason) throwBadRequest('请填写调整原因')

    const result = await adjustTeamTailSettlement({
      id,
      netAmountCents: input.netAmountCents,
      reason,
      operator: { id: operator.id, name: operator.name || operator.id, role: operator.role },
    })
    if (!result.ok) {
      switch (result.reason) {
        case 'NOT_FOUND':
          return throwNotFound('团队尾款结算单不存在')
        case 'NOT_ADJUSTABLE':
          return conflict(
            'TEAM_SETTLEMENT_NOT_ADJUSTABLE',
            '已打款或已结案的结算单不允许调整'
          )
        case 'REASON_REQUIRED':
          return throwBadRequest('请填写调整原因')
        case 'NO_CHANGE':
          return throwBadRequest('调整后净额与当前净额一致')
        default:
          return conflict('TEAM_SETTLEMENT_ADJUST_FAILED', '调整失败，请稍后重试')
      }
    }
    return result
  }

  /**
   * 批量确认（P3）：同一批次下逐单独立事务；已确认/结案/已打款自动跳过，
   * 单笔失败不影响其他单，返回逐单结果。
   */
  async batchConfirmTeamTailSettlements(
    batchId: string,
    input: { ids: string[]; remark?: string; carryoverMemo?: string },
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const ids = [...new Set((input.ids || []).map((id) => String(id || '').trim()).filter(Boolean))]
    if (ids.length === 0) throwBadRequest('请选择需要确认的结算单')
    if (ids.length > MAX_TEAM_TAIL_BATCH) {
      throwBadRequest(`单次最多确认 ${MAX_TEAM_TAIL_BATCH} 张结算单`)
    }

    const settlements = await listTeamTailSettlementsByBatch(batchId)
    const byId = new Map(settlements.map((row) => [row.id, row]))
    const remark = String(input.remark || '').trim().slice(0, 500)
    const carryoverMemo = String(input.carryoverMemo || '').trim().slice(0, 500)
    const results: Array<Record<string, unknown>> = []

    for (const id of ids) {
      const settlement = byId.get(id)
      if (!settlement) {
        results.push({
          id,
          settlementNo: '',
          ok: false,
          outcome: 'failed',
          reason: 'NOT_IN_BATCH',
          message: '结算单不存在或不属于该批次',
        })
        continue
      }
      if (settlement.status === 'paid') {
        results.push(skippedTeamTail(settlement, 'ALREADY_PAID', '已打款，自动跳过'))
        continue
      }
      if (settlement.status === 'confirmed') {
        results.push(skippedTeamTail(settlement, 'ALREADY_CONFIRMED', '已确认，自动跳过'))
        continue
      }
      if (settlement.status === 'no_payment') {
        results.push(skippedTeamTail(settlement, 'NO_PAYMENT', '净额为 0，已结案'))
        continue
      }

      try {
        const result = await this.confirmTeamTailSettlement(
          id,
          { remark, carryoverMemo },
          operator
        )
        results.push({
          id,
          settlementNo: result.settlement.settlementNo,
          ok: true,
          outcome: result.closedAsNoPayment ? 'closed_no_payment' : 'confirmed',
          idempotent: result.idempotent,
          closedDeductionCount: result.closedDeductionCount,
          message: result.closedAsNoPayment ? '净额为 0，已直接结案' : '确认成功',
        })
      } catch (error) {
        const detail = describeTeamTailError(error)
        results.push({
          id,
          settlementNo: settlement.settlementNo,
          ok: false,
          outcome: 'failed',
          reason: detail.code,
          message: detail.message,
        })
      }
    }

    return {
      batchId,
      results,
      summary: summarizeTeamTailBatch(results),
    }
  }

  /**
   * 批量打款（P3）：逐单复用单张打款事务与校验。
   * 每张结算单必须各自提供凭证与流水号（不再支持共用凭证）。
   * 单笔失败不影响其他单，重复提交返回逐单已处理结果。
   */
  async batchPayTeamTailSettlements(
    batchId: string,
    input: {
      items: Array<{
        id: string
        amountCents: number
        voucherId?: string
        voucherNo?: string
        remark?: string
      }>
      remark?: string
    },
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const items = Array.isArray(input.items) ? input.items : []
    if (items.length === 0) throwBadRequest('请选择需要打款的结算单')
    if (items.length > MAX_TEAM_TAIL_BATCH) {
      throwBadRequest(`单次最多打款 ${MAX_TEAM_TAIL_BATCH} 张结算单`)
    }

    const settlements = await listTeamTailSettlementsByBatch(batchId)
    const byId = new Map(settlements.map((row) => [row.id, row]))
    const batchRemark = String(input.remark || '').trim().slice(0, 500)
    const results: Array<Record<string, unknown>> = []

    for (const item of items) {
      const id = String(item?.id || '').trim()
      const settlement = byId.get(id)
      if (!settlement) {
        results.push({
          id,
          settlementNo: '',
          ok: false,
          outcome: 'failed',
          reason: 'NOT_IN_BATCH',
          message: '结算单不存在或不属于该批次',
        })
        continue
      }
      if (settlement.status === 'paid') {
        results.push({
          id,
          settlementNo: settlement.settlementNo,
          ok: true,
          outcome: 'already_paid',
          alreadyPaid: true,
          message: '该结算单已打款，返回原结果',
        })
        continue
      }

      const voucherId = String(item.voucherId || '').trim()
      const voucherNo = String(item.voucherNo || '').trim()
      if (!voucherId || !voucherNo) {
        results.push({
          id,
          settlementNo: settlement.settlementNo,
          ok: false,
          outcome: 'failed',
          reason: 'VOUCHER_REQUIRED',
          message: '每张结算单都必须上传自己的打款凭证并填写流水号',
        })
        continue
      }

      try {
        const result = await this.payTeamTailSettlement(
          id,
          {
            amountCents: item.amountCents,
            voucherId,
            voucherNo,
            remark: String(item.remark || '').trim().slice(0, 500) || batchRemark,
          },
          operator
        )
        results.push({
          id,
          settlementNo: result.settlement.settlementNo,
          ok: true,
          outcome: result.alreadyPaid ? 'already_paid' : 'paid',
          alreadyPaid: result.alreadyPaid,
          paidOrderCount: result.paidOrderCount,
          paidTailCents: result.paidTailCents,
          unsettledOrderCount: result.unsettledOrderCount,
          message: result.alreadyPaid ? '该结算单已打款' : '打款登记成功',
        })
      } catch (error) {
        const detail = describeTeamTailError(error)
        results.push({
          id,
          settlementNo: settlement.settlementNo,
          ok: false,
          outcome: 'failed',
          reason: detail.code,
          message: detail.message,
        })
      }
    }

    return {
      batchId,
      results,
      summary: summarizeTeamTailBatch(results),
    }
  }

  /**
   * 导出批次团队尾款结算明细 CSV（P3）：订单级明细。
   * 结构：团队块 → 逐单一行 → 团队小计 → 全批合计（传 settlementId 时只导出该团队，无全批合计）。
   * 财务列优先取 team_tail_settlement_items 快照；客户姓名/手机号/订单金额/下单时间/驳回原因回查 orders。
   */
  async exportTeamTailSettlementsCsv(
    batchId: string,
    operator: SettlementOperator,
    options: { settlementId?: string } = {}
  ): Promise<string> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')

    const allSettlements = await listTeamTailSettlementsByBatch(batchId)
    const settlementId = String(options.settlementId || '').trim()
    let settlements = allSettlements
    if (settlementId) {
      settlements = allSettlements.filter((item) => item.id === settlementId)
      if (settlements.length === 0) throwNotFound('团队尾款结算单不存在')
    }

    const items = await listTeamTailSettlementItemsBySettlementIds(
      settlements.map((item) => item.id)
    )
    if (items.length > MAX_TEAM_TAIL_EXPORT_ROWS) {
      throwBadRequest(
        `单次导出订单数 ${items.length} 超过上限 ${MAX_TEAM_TAIL_EXPORT_ROWS}，请按团队分批导出`
      )
    }

    const orderIds = [...new Set(items.map((item) => item.orderId).filter(Boolean))]
    const orderRows = await readOrdersForTeamTailExport(orderIds)
    const prepayRows = await readCommissionSnapshotsForTeamTailExport(orderIds)
    const orderMap = new Map(orderRows.map((row) => [row.id, row]))
    const prepayMap = new Map(
      prepayRows.map((row) => [row.orderId, Number(row.prepayAmountCents) || 0])
    )

    const header = [
      '批次号',
      '快照单号',
      '团队',
      '订单号',
      '产品/选项',
      '客户姓名',
      '脱敏手机号',
      '下单时间',
      '完成时间',
      '审核结果',
      '驳回原因',
      '订单金额',
      '预付金额',
      '尾款金额',
      '已付预付',
      '已付尾款',
      '已退款',
      '抵扣回收',
      '驳回扣减',
      '本单净额',
      '备注',
      '券商备注',
    ]

    const noteLine = escapeCsvCell(
      '口径说明：客户信息与订单金额为导出时点回查订单表所得，金额类为快照口径；券商备注为复合码订单 orders.remark 的导出时点值，非复合码订单留空；时间为北京时间（UTC+8）；空值表示无可取值。'
    )

    const total = emptyTeamTailBucket()
    const lines: string[] = [noteLine, header.map(escapeCsvCell).join(',')]

    settlements.forEach((settlement) => {
      const bucket = emptyTeamTailBucket()
      const teamItems = items.filter((item) => item.teamSettlementId === settlement.id)
      teamItems.forEach((item) => {
        const order = orderMap.get(item.orderId)
        const prepayCents = Number(prepayMap.get(item.orderId)) || 0
        const { row, orderPrice } = buildTeamTailItemRow({
          batchNo: batch.batchNo,
          settlement,
          item,
          order,
          prepayCents,
        })
        accumulateTeamTailBucket(bucket, row, item, orderPrice, prepayCents)
      })

      bucket.orderRows.forEach((row) => lines.push(row.map(escapeCsvCell).join(',')))
      lines.push(
        buildTeamTailSumRow(bucket, {
          batchNo: batch.batchNo,
          settlementNo: settlement.settlementNo,
          team: settlement.teamNameSnapshot,
          anchor: '团队小计',
          remark: buildTeamTailSubtotalRemark(bucket, settlement),
        })
          .map(escapeCsvCell)
          .join(',')
      )

      total.orderCount += bucket.orderCount
      total.qualifiedCount += bucket.qualifiedCount
      total.rejectedCount += bucket.rejectedCount
      total.pendingCount += bucket.pendingCount
      total.exceptionCount += bucket.exceptionCount
      total.productPrice += bucket.productPrice
      total.prepayCents += bucket.prepayCents
      total.tailCents += bucket.tailCents
      total.paidPrepayCents += bucket.paidPrepayCents
      total.paidTailCents += bucket.paidTailCents
      total.refundedCents += bucket.refundedCents
      total.offsetRecoveredCents += bucket.offsetRecoveredCents
      total.deductionCents += bucket.deductionCents
      total.netCents += bucket.netCents
    })

    if (!settlementId) {
      lines.push(
        buildTeamTailSumRow(total, {
          batchNo: batch.batchNo,
          settlementNo: '合计',
          team: '全批合计',
          anchor: '合计',
          remark: '',
        })
          .map(escapeCsvCell)
          .join(',')
      )
    }

    return `\uFEFF${lines.join('\n')}\n`
  }

  /**
   * 团队尾款打款凭证：复用 settlement_vouchers，scope=team_tail_payout。
   * 已打款/无需打款后不再允许上传；同文件哈希幂等返回已有记录。
   * 上传/替换后立即把该团队「当前生效凭证」指向新行，旧行保留为历史。
   */
  async uploadTeamTailSettlementVoucher(
    id: string,
    input: Omit<UploadVoucherInput, 'scope' | 'itemId'>,
    operator: SettlementOperator
  ): Promise<{ voucher: Record<string, unknown>; reused: boolean }> {
    assertAdmin(operator)
    const settlement = await readTeamTailSettlement(id)
    if (!settlement) throwNotFound('团队尾款结算单不存在')
    if (settlement.status === 'paid') {
      conflict('TEAM_SETTLEMENT_PAID', '已打款的结算单不能继续上传凭证')
    }
    if (settlement.status === 'no_payment') {
      conflict('TEAM_SETTLEMENT_NO_PAYMENT', '净额为 0 的结算单无需打款凭证')
    }

    const existing = await readSettlementVoucherByHash(
      'team_tail_payout',
      settlement.sourceBatchId,
      id,
      input.fileHash
    )
    if (existing) {
      await updateTeamTailSettlementVoucherId(id, existing.id)
      return { voucher: mapVoucher(existing), reused: true }
    }

    const voucherId = randomUUID()
    const result = await insertSettlementVoucher({
      id: voucherId,
      scope: 'team_tail_payout',
      batchId: settlement.sourceBatchId,
      itemId: id,
      fileUrl: toVoucherApiUrl(voucherId),
      storageKey: input.storageKey,
      fileHash: input.fileHash,
      fileName: input.fileName.slice(0, 255),
      mime: input.mime.slice(0, 100),
      size: input.size,
      uploadedBy: operator.id,
    })
    if (!result.ok) {
      const replay = await readSettlementVoucherByHash(
        'team_tail_payout',
        settlement.sourceBatchId,
        id,
        input.fileHash
      )
      if (replay) {
        await updateTeamTailSettlementVoucherId(id, replay.id)
        return { voucher: mapVoucher(replay), reused: true }
      }
      conflict('VOUCHER_CONFLICT', '凭证写入冲突，请重试')
    }
    await updateTeamTailSettlementVoucherId(id, voucherId)
    const voucher = await readSettlementVoucher(voucherId)
    if (!voucher) throwNotFound('凭证写入后未能读取，请刷新重试')
    return { voucher: mapVoucher(voucher), reused: false }
  }

  /** 确认前校验快照与当前预览一致，防止确认过期快照后重复打款 */
  private assertTeamTailSnapshotFresh(
    settlement: TeamTailSettlementRecord,
    items: TeamTailSettlementDetail['items'],
    team: TeamTailPreviewResult['teams'][number],
    orders: TeamTailPreviewResult['orders']
  ): void {
    const drift: string[] = []
    // 调整单会改变净额，比较时先剔除累计调整额
    if (settlement.netAmountCents - settlement.adjustmentCents !== team.netAmountCents) {
      drift.push('团队净额')
    }
    if (settlement.qualifiedTailCents !== team.qualifiedTailCents) drift.push('合格尾款')
    if (settlement.rejectedDeductionCents !== team.rejectedDeductionCents) {
      drift.push('驳回扣减')
    }
    if (settlement.orderCount !== team.orderCount) drift.push('订单数')

    const current = new Map(
      orders.filter((order) => order.teamKey === team.teamKey).map((order) => [order.orderId, order])
    )
    const snapshot = new Map(items.map((item) => [item.orderId, item]))
    if (snapshot.size !== current.size) drift.push('订单集合')

    for (const [orderId, item] of snapshot) {
      const now = current.get(orderId)
      if (!now) {
        drift.push(`订单 ${orderId} 已移出团队`)
        continue
      }
      if (
        item.kind !== now.kind ||
        item.snapshotTailCents !== now.snapshotTailCents ||
        item.paidTailDeductionCents !== now.paidTailDeductionCents ||
        item.qualifiedTailCents !== now.qualifiedTailCents ||
        item.deductionCents !== now.deductionCents
      ) {
        drift.push(`订单 ${orderId} 口径变化`)
      }
    }

    if (drift.length > 0) {
      conflict('TEAM_SNAPSHOT_STALE', '快照与当前数据不一致，请先重算后再确认', {
        fields: drift.slice(0, 10),
      })
    }
  }
}
