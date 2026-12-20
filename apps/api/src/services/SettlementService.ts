import { createHash, randomUUID } from 'node:crypto'
import { AppError, HttpStatus, throwBadRequest, throwForbidden, throwNotFound } from '@promo/shared'
import {
  readManager,
  readSettlementBatch,
  readSettlementBatchByIdempotencyKey,
  readSettlementItemsByBatch,
  readSettlementItem,
  readSettlementVouchersByBatch,
  readSettlementVoucher,
  readSettlementVoucherByHash,
  readSettlementCandidates,
  readOrdersForSettlement,
  listSettlementBatches,
  listSettlementItems,
  listCommissionPaidBatches,
  listCommissionPaidBatchItems,
  commissionPaidBatchId,
  createSettlementBatchTx,
  registerSettlementFunding,
  reviewSettlementFunding,
  cancelSettlementBatch,
  applySettlementItemPayment,
  confirmSettlementItem,
  insertSettlementVoucher,
  getSettlementReconciliation,
  generateTeamTailSettlementDrafts,
  confirmTeamTailSettlement,
  payTeamTailSettlement,
  reopenTeamTailSettlement,
  adjustTeamTailSettlement,
  listTeamTailSettlementsByBatch,
  listTeamUserIdsBySettlementIds,
  readCustomersByTeamUserIds,
  listTeamTailSettlementItemsBySettlementIds,
  readOrdersForTeamTailExport,
  isCompoundOrderRow,
  readCommissionSnapshotsForTeamTailExport,
  readTeamTailPreviewWithCarryIn,
  readTeamTailBackfillPreview,
  readTeamTailCarryoverHealth,
  formatCarryInSummary,
  readTeamTailSettlement,
  readTeamTailSettlementDetail,
  recalculateTeamTailSettlementDraft,
  type GenerateTeamTailSettlementsResult,
  type ConfirmTeamTailSettlementResult,
  type PayTeamTailSettlementResult,
  type ReopenTeamTailSettlementResult,
  type AdjustTeamTailSettlementResult,
  type TeamTailPreviewResult,
  type TeamTailBackfillPreview,
  type TeamTailCarryoverHealthResult,
  type TeamTailSettlementDetail,
  type TeamTailSettlementRecord,
  type SettlementBatchRow,
  type SettlementItemRow,
  type SettlementVoucherRow,
  type SettlementBatchListParams,
  type SettlementItemListParams,
  type SettlementReconciliationParams,
  type CustomerRecord,
} from '../data/index.js'
import { formatMySQLDateTime, toBeijingText } from '../data/utils.js'
import { toVoucherApiUrl } from '../utils/settlementVoucherStorage.js'
import { maskPhone } from '../utils/phone.js'
import { toTeamPaymentView } from '../utils/dailyOrders.js'
import logger from '../utils/logger.js'
import { queueTeamTailPaidNotifications } from './NotificationService.js'
import { buildPrepayBatchNo } from './paymentBatchNo.js'

/** 单批最多订单数，避免一次事务过大 */
export const MAX_BATCH_ITEMS = 500

/** 团队尾款批量确认/打款单次上限 */
export const MAX_TEAM_TAIL_BATCH = 200

/** 团队尾款订单明细导出单次上限（超限返回业务错误，不截断） */
export const MAX_TEAM_TAIL_EXPORT_ROWS = 5000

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

/**
 * 生成导出列「产品/选项」：
 * - 选项为空 → 产品名原样；
 * - 产品名已以「 / 选项」结尾（快照已合成）→ 原样，避免重复拼接；
 * - 产品名与选项名相同 → 只输出一段；
 * - 其余 → 产品名 + ' / ' + 选项。
 * 使用精确后缀匹配，避免选项名自身含 ' / ' 时误判。
 */
export function buildProductOptionText(productName: string, optionLabel: string): string {
  const base = String(productName || '').trim()
  const option = String(optionLabel || '').trim()
  if (!base) return option
  if (!option) return base
  if (base === option) return base
  if (base.endsWith(` / ${option}`)) return base
  return `${base} / ${option}`
}

export const BATCH_STATUS = {
  PENDING_FUNDING: 'pending_funding',
  FUNDED_PENDING_REVIEW: 'funded_pending_review',
  FUNDED: 'funded',
  PAYING: 'paying',
  COMPLETED: 'completed',
  PARTIAL: 'partial',
  CANCELED: 'canceled',
  NO_PAYMENT: 'no_payment',
} as const

export const ITEM_STATUS = {
  PENDING: 'pending',
  PAID: 'paid',
  CONFIRMED: 'confirmed',
  FAILED: 'failed',
  CANCELED: 'canceled',
  INCLUDED: 'included',
  ZERO_DUE: 'zero_due',
} as const

export type SettlementOperator = {
  id: string
  role: 'admin' | 'manager' | 'user'
  name?: string
}

export interface CreateBatchInput {
  orderIds: string[]
  remark?: string
  idempotencyKey: string
}

export interface FundingInput {
  amount?: string | number
  amountCents?: number
  fundingAccount: string
  fundingVoucherNo?: string
  voucherId?: string
}

export interface PayItemInput {
  amount?: string | number
  amountCents?: number
  paymentMethod?: string
  payoutVoucherNo?: string
  paidAt?: string
  voucherId?: string
}

export interface UploadVoucherInput {
  scope?: string
  itemId?: string
  storageKey: string
  fileName: string
  mime: string
  size: number
  fileHash: string
}

export interface BatchListQuery extends SettlementBatchListParams {
  managerId?: string
}

export interface ItemListQuery extends SettlementItemListParams {
  managerId?: string
}

/** 平台应付（预付/尾款已打款）聚合查询 */
export interface CommissionPaidBatchQuery {
  managerId?: string
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page?: number
  pageSize?: number
}

export interface CommissionPaidBatchItemQuery {
  payDate: string
  settleStage: string
  managerId: string
  teamName: string
}

export interface CandidateQuery {
  managerId?: string
  keyword?: string
  page?: number
  pageSize?: number
}

/** 金额转整数分；格式非法返回 null */
export function toCents(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null
    const cents = Math.round(value * 100)
    if (!Number.isSafeInteger(cents)) return null
    if (Math.abs(value * 100 - cents) > 1e-6) return null
    return cents
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
    const [whole, fraction = ''] = trimmed.split('.')
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    return Number.isSafeInteger(cents) ? cents : null
  }
  return null
}

function parseMoney(input: { amount?: string | number; amountCents?: number }): number | null {
  if (input.amountCents !== undefined && input.amountCents !== null) {
    return Number.isSafeInteger(input.amountCents) && input.amountCents >= 0
      ? input.amountCents
      : null
  }
  return toCents(input.amount)
}

export function computeCreateRequestHash(orderIds: string[], remark: string): string {
  const normalized = [...new Set(orderIds)].sort()
  return createHash('sha256')
    .update(JSON.stringify({ orderIds: normalized, remark: remark || '' }))
    .digest('hex')
}

function conflict(reason: string, message: string, details: Record<string, unknown> = {}): never {
  throw new AppError(message, HttpStatus.CONFLICT, HttpStatus.CONFLICT, { reason, ...details })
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

function assertAdmin(operator: SettlementOperator): void {
  if (operator.role !== 'admin') {
    throwForbidden('仅平台管理员可执行该操作')
  }
}

function assertBatchAccess(batch: SettlementBatchRow, operator: SettlementOperator): void {
  if (operator.role === 'admin') return
  if (batch.managerId !== operator.id) {
    throwForbidden('无权操作其他经理的结算批次')
  }
}

function formatNow(): string {
  return formatMySQLDateTime(new Date()) || ''
}

function normalizeDateTime(value?: string): string {
  return formatMySQLDateTime(value || new Date()) || formatNow()
}

function mapBatch(row: SettlementBatchRow): Record<string, unknown> {
  return {
    ...row,
    totalPayableCents: Number(row.totalPayableCents) || 0,
    itemCount: Number(row.itemCount) || 0,
    paidItemCount: Number(row.paidItemCount) || 0,
    confirmedItemCount: Number(row.confirmedItemCount) || 0,
    fundingAmountCents:
      row.fundingAmountCents === null || row.fundingAmountCents === undefined
        ? null
        : Number(row.fundingAmountCents),
    isBackfill: Boolean(row.isBackfill),
  }
}

function mapItem(row: SettlementItemRow): Record<string, unknown> {
  return {
    ...row,
    payeePhoneSnapshot: maskPhone(row.payeePhoneSnapshot),
    grossAmountCents: Number(row.grossAmountCents) || 0,
    feeCents: Number(row.feeCents) || 0,
    payableAmountCents: Number(row.payableAmountCents) || 0,
    paidAmountCents: Number(row.paidAmountCents) || 0,
    adjustedAmountCents: Number(row.adjustedAmountCents) || 0,
    isBackfill: Boolean(row.isBackfill),
  }
}

function mapVoucher(row: SettlementVoucherRow): Record<string, unknown> {
  return { ...row, size: Number(row.size) || 0 }
}

function escapeCsv(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return `"${text.replace(/"/g, '""')}"`
}

function centsToYuan(cents: number): string {
  return (cents / 100).toFixed(2)
}

export class SettlementService {
  async getCandidates(
    query: CandidateQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number }> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    const result = await readSettlementCandidates({
      managerId,
      keyword: query.keyword,
      page: query.page,
      pageSize: query.pageSize,
    })
    return {
      list: result.list.map((row) => ({
        ...row,
        productPrice: Number(row.productPrice) || 0,
        payableAmountCents: Number(row.payableAmountCents) || 0,
        commissionAmount: row.commissionAmount === null ? null : Number(row.commissionAmount),
      })),
      total: result.total,
    }
  }

  async createBatch(
    input: CreateBatchInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    const orderIds = [...new Set((input.orderIds || []).map((id) => String(id).trim()).filter(Boolean))]
    if (orderIds.length === 0) {
      throwBadRequest('请选择需要加入批次的订单')
    }
    if (orderIds.length > MAX_BATCH_ITEMS) {
      conflict('BATCH_LIMIT_EXCEEDED', `单批次最多 ${MAX_BATCH_ITEMS} 笔订单`, {
        maxItems: MAX_BATCH_ITEMS,
        actualItems: orderIds.length,
      })
    }
    const idempotencyKey = String(input.idempotencyKey || '').trim()
    if (!idempotencyKey) {
      throwBadRequest('缺少幂等键 Idempotency-Key')
    }
    const remark = String(input.remark || '').trim().slice(0, 500)
    const requestHash = computeCreateRequestHash(orderIds, remark)

    const existing = await readSettlementBatchByIdempotencyKey(idempotencyKey)
    if (existing) {
      if (existing.requestHash !== requestHash) {
        conflict('IDEMPOTENCY_KEY_REUSED', '幂等键已被不同的请求使用')
      }
      const detail = await this.getBatchDetail(existing.id, operator)
      return { ...detail, replayed: true }
    }

    const orders = await readOrdersForSettlement(orderIds)
    if (orders.length !== orderIds.length) {
      const found = new Set(orders.map((order) => order.id))
      throw new AppError('部分订单不存在', HttpStatus.NOT_FOUND, HttpStatus.NOT_FOUND, {
        reason: 'ORDER_NOT_FOUND',
        orderIds: orderIds.filter((id) => !found.has(id)),
      })
    }

    if (operator.role !== 'admin' && orders.some((order) => order.managerId !== operator.id)) {
      throwForbidden('只能选择本团队的订单')
    }
    const managerIds = new Set(orders.map((order) => order.managerId || ''))
    if (managerIds.size > 1) {
      conflict('MIXED_MANAGERS', '所选订单属于不同经理，不能合并为同一批次')
    }

    const notEligible = orders
      .filter(
        (order) =>
          !['approved', 'pending_payment', 'settled', 'rejected'].includes(order.status)
      )
      .map((order) => order.id)
    if (notEligible.length > 0) {
      conflict('ORDER_NOT_ELIGIBLE', '存在状态不是「已通过 / 待发放 / 已结算 / 已驳回」的订单', {
        orderIds: notEligible,
      })
    }
    const alreadyInBatch = orders
      .filter((order) => !!order.payoutBatchId)
      .map((order) => order.id)
    if (alreadyInBatch.length > 0) {
      conflict('ORDER_ALREADY_IN_BATCH', '存在已加入其他批次的订单', { orderIds: alreadyInBatch })
    }

    const managerId = orders[0].managerId || ''
    const manager = managerId ? await readManager(managerId) : null
    const managerNameSnapshot =
      (manager?.teamName || manager?.name || orders[0].teamName || '').trim()

    const items = orders.map((order) => {
      // 驳回单按 0 元计入，不产生应付；其余订单必须价格合法
      const isRejected = order.status === 'rejected'
      const cents = isRejected ? 0 : toCents(order.productPrice)
      if (cents === null) {
        conflict('INVALID_ORDER_PRICE', '存在价格非法的订单，无法生成结算金额', {
          orderId: order.id,
          productPrice: order.productPrice,
        })
      }
      return {
        id: randomUUID(),
        orderId: order.id,
        commissionId: '',
        userId: order.userId || '',
        payeeNameSnapshot: order.userName || '',
        payeePhoneSnapshot: order.userPhone || '',
        payeeAccountSnapshot: order.fundAccount || '',
        productNameSnapshot: [order.productName, order.optionLabel].filter(Boolean).join(' / ').slice(0, 500),
        grossAmountCents: isRejected ? 0 : cents,
        feeCents: 0,
        payableAmountCents: cents,
      }
    })
    const totalPayableCents = items.reduce((sum, item) => sum + item.payableAmountCents, 0)

    const txResult = await createSettlementBatchTx({
      id: randomUUID(),
      managerId,
      managerNameSnapshot,
      // 经理结算独立于团队结算：批次只做经理 → 平台交款
      settleMode: 'manager_only',
      totalPayableCents,
      itemCount: items.length,
      idempotencyKey,
      requestHash,
      createdBy: operator.id,
      remark,
      items,
    })

    if (!txResult.ok) {
      if (txResult.reason === 'IDEMPOTENCY_CONFLICT') {
        const replay = await readSettlementBatchByIdempotencyKey(idempotencyKey)
        if (replay && replay.requestHash === requestHash) {
          const detail = await this.getBatchDetail(replay.id, operator)
          return { ...detail, replayed: true }
        }
        conflict('IDEMPOTENCY_KEY_REUSED', '幂等键已被不同的请求使用')
      }
      if (txResult.reason === 'BATCH_NO_CONFLICT') {
        conflict('BATCH_NO_CONFLICT', '批次号生成冲突，请重试')
      }
      if (txResult.reason === 'BATCH_RETRY_EXHAUSTED') {
        conflict('BATCH_RETRY_EXHAUSTED', '批次创建繁忙，请稍后重试')
      }
      if (txResult.reason === 'ORDER_ALREADY_IN_BATCH') {
        conflict('ORDER_ALREADY_IN_BATCH', '订单已被其他批次占用', {
          ...(txResult.orderId ? { orderIds: [txResult.orderId] } : {}),
        })
      }
      conflict('ORDER_NOT_ELIGIBLE', '订单状态已变化，请刷新后重试', {
        ...(txResult.orderId ? { orderIds: [txResult.orderId] } : {}),
      })
    }

    const batch = await readSettlementBatchByIdempotencyKey(idempotencyKey)
    if (!batch) {
      throwNotFound('批次创建后未能读取，请刷新重试')
    }
    const detail = await this.getBatchDetail(batch.id, operator)
    return { ...detail, batchNo: txResult.batchNo }
  }

  async listBatches(
    query: BatchListQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    const result = await listSettlementBatches({
      managerId,
      status: query.status,
      keyword: query.keyword,
      startDate: query.startDate,
      endDate: query.endDate,
      page: query.page,
      pageSize: query.pageSize,
    })
    return {
      list: result.list.map(mapBatch),
      total: result.total,
      page: Math.max(1, query.page || 1),
      pageSize: Math.min(100, Math.max(1, query.pageSize || 20)),
    }
  }

  async getBatchDetail(
    batchId: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    const [items, vouchers] = await Promise.all([
      readSettlementItemsByBatch(batchId),
      readSettlementVouchersByBatch(batchId),
    ])
    const batchView = mapBatch(batch)
    if (operator.role === 'manager') {
      batchView.canCancel = this.canCancelBatch(batch, operator, items)
    }
    return {
      batch: batchView,
      items: items.map(mapItem),
      vouchers: vouchers.map(mapVoucher),
    }
  }

  /** 经理端撤销入口的判定口径；服务层撤销时仍会二次校验并加锁 */
  private canCancelBatch(
    batch: SettlementBatchRow,
    operator: SettlementOperator,
    items: SettlementItemRow[]
  ): boolean {
    if (batch.settleMode !== 'manager_only') return false
    // 只允许 pending_funding：登记付款后变 funded_pending_review，复核通过后变 completed，均被拦截
    if (batch.status !== BATCH_STATUS.PENDING_FUNDING) return false
    if (batch.fundingRegisteredAt) return false
    if (batch.fundingAmountCents !== null && batch.fundingAmountCents !== undefined) return false
    if (batch.managerId !== operator.id || batch.createdBy !== operator.id) return false
    return !items.some(
      (item) =>
        item.status === ITEM_STATUS.CONFIRMED ||
        item.status === ITEM_STATUS.PAID ||
        Number(item.paidAmountCents) > 0
    )
  }

  async registerFunding(
    batchId: string,
    input: FundingInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    // 历史团队结算批次在经理端只读，后续处理统一由平台操作
    if (batch.settleMode === 'legacy_team_payout' && operator.role === 'manager') {
      conflict('LEGACY_BATCH_READONLY', '历史批次已归档为只读，请联系平台处理')
    }

    const amountCents = parseMoney(input)
    if (amountCents === null || amountCents <= 0) {
      throwBadRequest('付款金额格式不正确')
    }
    const fundingAccount = String(input.fundingAccount || '').trim().slice(0, 200)
    if (!fundingAccount) {
      throwBadRequest('请填写付款账户摘要')
    }

    // 幂等：同金额重复登记直接返回当前详情
    if (batch.status !== BATCH_STATUS.PENDING_FUNDING) {
      if (
        Number(batch.fundingAmountCents) === amountCents &&
        ([
          BATCH_STATUS.FUNDED_PENDING_REVIEW,
          BATCH_STATUS.FUNDED,
          BATCH_STATUS.PAYING,
          BATCH_STATUS.COMPLETED,
        ] as string[]).includes(batch.status)
      ) {
        return this.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '当前批次状态不允许登记付款', { status: batch.status })
    }

    const expected = Number(batch.totalPayableCents) || 0
    if (amountCents !== expected) {
      conflict('AMOUNT_MISMATCH', '付款金额与批次应付总额不一致', {
        expectedAmountCents: expected,
        actualAmountCents: amountCents,
      })
    }

    if (input.voucherId) {
      const voucher = await readSettlementVoucher(input.voucherId)
      if (!voucher || voucher.batchId !== batchId || voucher.scope !== 'batch_funding') {
        throwBadRequest('付款凭证无效或不属于当前批次')
      }
    }

    const ok = await registerSettlementFunding(batchId, {
      amountCents,
      fundingAccount,
      fundingVoucherNo: String(input.fundingVoucherNo || '').trim().slice(0, 100),
      operatorId: operator.id,
      fundingRegisteredAt: formatNow(),
    })
    if (!ok) {
      const latest = await readSettlementBatch(batchId)
      if (latest && Number(latest.fundingAmountCents) === amountCents) {
        return this.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '批次状态已变化，请刷新后重试')
    }
    return this.getBatchDetail(batchId, operator)
  }

  async reviewFunding(
    batchId: string,
    action: 'approve' | 'reject',
    remark: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')

    if (action === 'reject' && !String(remark || '').trim()) {
      throwBadRequest('驳回时必须填写原因')
    }
    if (batch.status === BATCH_STATUS.FUNDED && action === 'approve') {
      return this.getBatchDetail(batchId, operator)
    }
    if (batch.status !== BATCH_STATUS.FUNDED_PENDING_REVIEW) {
      conflict('INVALID_BATCH_STATUS', '当前批次不在待复核状态', { status: batch.status })
    }

    const result = await reviewSettlementFunding(
      batchId,
      action,
      operator.id,
      String(remark || '').trim().slice(0, 500)
    )
    if (result !== 'ok') {
      const latest = await readSettlementBatch(batchId)
      if (latest?.status === BATCH_STATUS.FUNDED && action === 'approve') {
        return this.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '批次状态已变化，请刷新后重试')
    }
    return this.getBatchDetail(batchId, operator)
  }

  /**
   * 经理撤销自己创建、且尚未登记付款/未被平台复核通过的批次。
   * 撤销锁定点已从「接收确认」迁移为「登记付款 / 复核通过」；
   * 字段 receivedAt/receivedBy 已废弃，不再参与判定。
   * 归属、状态、付款登记、明细与团队结算引用全部在服务层校验，
   * 数据层事务再加锁二次校验，防止仅靠前端隐藏按钮。
   */
  async cancelBatch(
    batchId: string,
    reason: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    if (operator.role !== 'manager') {
      throwForbidden('仅创建批次的经理本人可撤销批次')
    }
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    if (batch.settleMode === 'legacy_team_payout') {
      conflict('LEGACY_BATCH_READONLY', '历史团队结算批次已归档为只读，不能撤销，请联系平台处理')
    }
    if (batch.createdBy !== operator.id) {
      throwForbidden('只能撤销自己创建的结算批次')
    }
    if (batch.status !== BATCH_STATUS.PENDING_FUNDING) {
      conflict('BATCH_NOT_CANCELABLE', '当前批次状态不允许撤销', { status: batch.status })
    }
    if (
      batch.fundingRegisteredAt ||
      (batch.fundingAmountCents !== null && batch.fundingAmountCents !== undefined)
    ) {
      conflict('BATCH_FUNDING_REGISTERED', '批次已登记付款，不能撤销')
    }

    const items = await readSettlementItemsByBatch(batchId)
    if (items.some((item) => item.status === ITEM_STATUS.CONFIRMED)) {
      conflict('BATCH_HAS_CONFIRMED_ITEMS', '批次内已有确认到账的明细，不能撤销')
    }
    if (
      items.some(
        (item) => item.status === ITEM_STATUS.PAID || Number(item.paidAmountCents) > 0
      )
    ) {
      conflict('BATCH_HAS_PAID_ITEMS', '批次内已有打款记录的明细，不能撤销')
    }

    const normalizedReason = String(reason || '').trim().slice(0, 500) || '经理撤销批次'
    const result = await cancelSettlementBatch(batchId, {
      operatorId: operator.id,
      reason: normalizedReason,
    })
    if (result === 'NOT_FOUND') throwNotFound('结算批次不存在')
    if (result === 'FUNDING_REGISTERED') {
      conflict('BATCH_FUNDING_REGISTERED', '批次已登记付款，不能撤销')
    }
    if (result === 'HAS_CONFIRMED_ITEMS') {
      conflict('BATCH_HAS_CONFIRMED_ITEMS', '批次内已有确认到账的明细，不能撤销')
    }
    if (result === 'HAS_PAID_ITEMS') {
      conflict('BATCH_HAS_PAID_ITEMS', '批次内已有打款记录的明细，不能撤销')
    }
    if (result === 'HAS_TEAM_SETTLEMENT') {
      conflict(
        'BATCH_HAS_TEAM_SETTLEMENT',
        '批次内订单已进入团队结算（预付/尾款），撤销会破坏团队结算批次入口，已禁止撤销'
      )
    }
    if (result === 'STATUS_CONFLICT') {
      conflict('BATCH_NOT_CANCELABLE', '批次状态已变化，请刷新后重试')
    }
    return this.getBatchDetail(batchId, operator)
  }

  async payItem(
    itemId: string,
    input: PayItemInput,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    const item = await readSettlementItem(itemId)
    if (!item || item.active === null) throwNotFound('结算明细不存在')
    const batch = await readSettlementBatch(item.batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    if (batch.settleMode === 'manager_only') {
      conflict('MANAGER_ONLY_READONLY', '经理结算批次仅需向平台交款，不再登记向推广者打款')
    }

    const amountCents = parseMoney(input)
    if (amountCents === null || amountCents <= 0) {
      throwBadRequest('打款金额格式不正确')
    }
    if (item.status === ITEM_STATUS.CONFIRMED) {
      conflict('ITEM_ALREADY_CONFIRMED', '该笔已确认到账，不能重复打款')
    }
    if (![ITEM_STATUS.PENDING, ITEM_STATUS.FAILED].includes(item.status as 'pending' | 'failed')) {
      conflict('INVALID_ITEM_STATUS', '当前明细状态不允许登记打款', { status: item.status })
    }
    if (![BATCH_STATUS.FUNDED, BATCH_STATUS.PAYING, BATCH_STATUS.PARTIAL].includes(
      batch.status as 'funded' | 'paying' | 'partial'
    )) {
      conflict('BATCH_NOT_FUNDED', '批次尚未确认收到经理款项，不能登记打款', { status: batch.status })
    }

    const payable = Number(item.payableAmountCents) || 0
    const paid = Number(item.paidAmountCents) || 0
    const remaining = payable - paid
    if (amountCents > remaining) {
      conflict('OVERPAY', '打款金额超过剩余应付金额', {
        payableAmountCents: payable,
        paidAmountCents: paid,
        remainingAmountCents: remaining,
        actualAmountCents: amountCents,
      })
    }

    if (input.voucherId) {
      const voucher = await readSettlementVoucher(input.voucherId)
      if (
        !voucher ||
        voucher.batchId !== item.batchId ||
        voucher.scope !== 'item_payout' ||
        voucher.itemId !== item.id
      ) {
        throwBadRequest('打款凭证无效或不属于当前明细')
      }
    }

    const result = await applySettlementItemPayment({
      itemId,
      amountCents,
      paymentMethod: String(input.paymentMethod || '').trim().slice(0, 32),
      payoutVoucherNo: String(input.payoutVoucherNo || '').trim().slice(0, 100),
      paidAt: normalizeDateTime(input.paidAt),
      paidBy: operator.id,
    })

    if (!result.ok) {
      if (result.reason === 'OVERPAY') {
        conflict('OVERPAY', '打款金额超过剩余应付金额')
      }
      if (result.reason === 'BATCH_NOT_FUNDED') {
        conflict('BATCH_NOT_FUNDED', '批次尚未确认收到经理款项，不能登记打款')
      }
      if (result.reason === 'NOT_FOUND') throwNotFound('结算明细不存在')
      conflict('INVALID_ITEM_STATUS', '明细状态已变化，请刷新后重试')
    }

    const latestBatch = await readSettlementBatch(item.batchId)
    return {
      item: mapItem(result.item),
      batch: latestBatch ? mapBatch(latestBatch) : null,
    }
  }

  async confirmItem(
    itemId: string,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const item = await readSettlementItem(itemId)
    if (!item) throwNotFound('结算明细不存在')

    const result = await confirmSettlementItem(itemId, operator.id)
    if (!result.ok) {
      if (result.reason === 'NOT_FOUND') throwNotFound('结算明细不存在')
      if (result.reason === 'ORDER_STATE_CONFLICT') {
        conflict('ORDER_STATE_CONFLICT', '订单状态不是「待打款」，无法确认到账')
      }
      conflict('INVALID_ITEM_STATUS', '仅已登记打款的明细可以确认到账', {
        status: result.item?.status,
      })
    }
    const batch = await readSettlementBatch(item.batchId)
    return {
      item: mapItem(result.item),
      batchStatus: result.batchStatus,
      batch: batch ? mapBatch(batch) : null,
    }
  }

  async listItems(
    query: ItemListQuery,
    operator: SettlementOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    const result = await listSettlementItems({
      batchId: query.batchId,
      managerId,
      status: query.status,
      keyword: query.keyword,
      startDate: query.startDate,
      endDate: query.endDate,
      page: query.page,
      pageSize: query.pageSize,
    })
    return {
      list: result.list.map((row) => ({ ...mapItem(row), batchNo: row.batchNo, managerId: row.managerId })),
      total: result.total,
      page: Math.max(1, query.page || 1),
      pageSize: Math.min(100, Math.max(1, query.pageSize || 20)),
    }
  }

  async uploadVoucher(
    batchId: string,
    input: UploadVoucherInput,
    operator: SettlementOperator
  ): Promise<{ voucher: Record<string, unknown>; reused: boolean }> {
    const batch = await readSettlementBatch(batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    if (batch.settleMode === 'legacy_team_payout' && operator.role === 'manager') {
      conflict('LEGACY_BATCH_READONLY', '历史批次已归档为只读，请联系平台处理')
    }
    if (([BATCH_STATUS.CANCELED, BATCH_STATUS.COMPLETED] as string[]).includes(batch.status)) {
      conflict('INVALID_BATCH_STATUS', '批次已结束，不能再上传凭证', { status: batch.status })
    }

    const scope = input.scope === 'item_payout' ? 'item_payout' : 'batch_funding'
    if (scope === 'item_payout' && batch.settleMode === 'manager_only') {
      conflict('MANAGER_ONLY_READONLY', '经理结算批次不再登记向推广者打款凭证')
    }
    let itemId = ''
    if (scope === 'item_payout') {
      itemId = String(input.itemId || '').trim()
      if (!itemId) throwBadRequest('明细打款凭证必须指定明细')
      const item = await readSettlementItem(itemId)
      if (!item || item.batchId !== batchId) throwBadRequest('明细不存在或不属于当前批次')
    }

    const existing = await readSettlementVoucherByHash(scope, batchId, itemId, input.fileHash)
    if (existing) {
      return { voucher: mapVoucher(existing), reused: true }
    }

    const id = randomUUID()
    const result = await insertSettlementVoucher({
      id,
      scope,
      batchId,
      itemId,
      fileUrl: toVoucherApiUrl(id),
      storageKey: input.storageKey,
      fileHash: input.fileHash,
      fileName: input.fileName.slice(0, 255),
      mime: input.mime.slice(0, 100),
      size: input.size,
      uploadedBy: operator.id,
    })
    if (!result.ok) {
      const replay = await readSettlementVoucherByHash(scope, batchId, itemId, input.fileHash)
      if (replay) return { voucher: mapVoucher(replay), reused: true }
      conflict('VOUCHER_CONFLICT', '凭证写入冲突，请重试')
    }
    const voucher = await readSettlementVoucher(id)
    if (!voucher) throwNotFound('凭证写入后未能读取，请刷新重试')
    return { voucher: mapVoucher(voucher), reused: false }
  }

  async getVoucherForDownload(
    voucherId: string,
    operator: SettlementOperator
  ): Promise<SettlementVoucherRow> {
    const voucher = await readSettlementVoucher(voucherId)
    if (!voucher) throwNotFound('凭证不存在')
    const batch = await readSettlementBatch(voucher.batchId)
    if (!batch) throwNotFound('结算批次不存在')
    assertBatchAccess(batch, operator)
    return voucher
  }

  async exportBatchCsv(batchId: string, operator: SettlementOperator): Promise<string> {
    const detail = await this.getBatchDetail(batchId, operator)
    const batch = detail.batch as Record<string, unknown>
    const header = [
      '批次号',
      '经理/团队',
      '批次状态',
      '明细数',
      '应付总额(元)',
      '经理付款金额(元)',
      '付款账户',
      '付款凭证号',
      '付款登记时间',
      '平台复核时间',
      '创建时间',
      '完成时间',
      '取消原因',
    ]
    const line = [
      batch.batchNo,
      batch.managerNameSnapshot,
      batch.status,
      batch.itemCount,
      centsToYuan(Number(batch.totalPayableCents) || 0),
      batch.fundingAmountCents === null ? '' : centsToYuan(Number(batch.fundingAmountCents)),
      batch.fundingAccount,
      batch.fundingVoucherNo,
      toBeijingText(batch.fundingRegisteredAt as string | Date | null | undefined),
      toBeijingText(batch.fundingConfirmedAt as string | Date | null | undefined),
      toBeijingText(batch.createdAt as string | Date | null | undefined),
      toBeijingText(batch.completedAt as string | Date | null | undefined),
      batch.cancelReason,
    ]
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${line.map(escapeCsv).join(',')}\n`
  }

  async exportItemsCsv(query: ItemListQuery, operator: SettlementOperator): Promise<string> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    const result = await listSettlementItems({
      batchId: query.batchId,
      managerId,
      status: query.status,
      keyword: query.keyword,
      startDate: query.startDate,
      endDate: query.endDate,
      forExport: true,
    })
    const header = [
      '批次号',
      '订单号',
      '用户姓名',
      '手机号',
      '收款账号',
      '产品',
      '订单金额(元)',
      '应付金额(元)',
      '已付金额(元)',
      '明细状态',
      '打款方式',
      '打款凭证号',
      '打款时间',
      '到账确认时间',
    ]
    const lines = result.list.map((row) =>
      [
        row.batchNo,
        row.orderId,
        row.payeeNameSnapshot,
        maskPhone(row.payeePhoneSnapshot),
        row.payeeAccountSnapshot,
        row.productNameSnapshot,
        centsToYuan(Number(row.grossAmountCents) || 0),
        centsToYuan(Number(row.payableAmountCents) || 0),
        centsToYuan(Number(row.paidAmountCents) || 0),
        row.status,
        row.paymentMethod,
        row.payoutVoucherNo,
        toBeijingText(row.paidAt),
        toBeijingText(row.confirmedAt),
      ]
        .map(escapeCsv)
        .join(',')
    )
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${lines.join('\n')}\n`
  }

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
        .map(escapeCsv)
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
      .map(escapeCsv)
      .join(',')
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${[...lines, totalLine].join('\n')}\n`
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
    return attachTeamPaymentSummary(records)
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
      switch (result.reason) {
        case 'NOT_FOUND':
          return throwNotFound('团队尾款结算单不存在')
        case 'ALREADY_PAID':
          return conflict('TEAM_SETTLEMENT_PAID', '该结算单已打款，不能再次确认')
        case 'NOT_DRAFT':
          return conflict('TEAM_SETTLEMENT_NOT_DRAFT', '仅 draft 状态的团队尾款结算单可确认')
        case 'DEDUCTION_CONFLICT':
          return conflict(
            'TEAM_SETTLEMENT_DEDUCTION_CONFLICT',
            '驳回扣减对应的应退任务已被其他结算单结案'
          )
        case 'ORDER_CONFLICT':
          return conflict(
            'TEAM_SETTLEMENT_ORDER_CONFLICT',
            '订单已在其他已确认/已打款的团队结算单中',
            { conflicts: result.conflicts || [] }
          )
        default:
          return conflict(
            'TEAM_SETTLEMENT_CONFIRM_FAILED',
            '确认团队尾款结算单失败，请稍后重试'
          )
      }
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
      switch (result.reason) {
        case 'NOT_FOUND':
          return throwNotFound('团队尾款结算单不存在')
        case 'NOT_CONFIRMED':
          return conflict('TEAM_SETTLEMENT_NOT_CONFIRMED', '请先确认快照后再打款')
        case 'NO_PAYMENT_REQUIRED':
          return conflict(
            'TEAM_SETTLEMENT_NO_PAYMENT',
            '净额为 0，确认后已直接结案，无需打款'
          )
        case 'CARRYOVER_NOT_PAYABLE':
          return conflict('TEAM_SETTLEMENT_CARRYOVER', '净额为负的结算单走挂账，不允许打款')
        case 'VOUCHER_REQUIRED':
          return throwBadRequest('打款凭证与打款流水号均为必填')
        case 'AMOUNT_MISMATCH':
          return conflict(
            'TEAM_SETTLEMENT_AMOUNT_MISMATCH',
            '打款金额必须等于快照净额，不支持部分打款',
            { expectedNetAmountCents: result.expectedNetAmountCents }
          )
        case 'ORDER_CONFLICT':
          return conflict(
            'TEAM_SETTLEMENT_ORDER_CONFLICT',
            '订单已在其他已确认/已打款的团队结算单中',
            { conflicts: result.conflicts || [] }
          )
        case 'SNAPSHOT_ITEM_INVALID':
          return conflict(
            'TEAM_SETTLEMENT_SNAPSHOT_INVALID',
            '快照明细与当前佣金数据不一致，请人工核对'
          )
        case 'TAIL_ALREADY_PAID':
          return conflict(
            'TEAM_SETTLEMENT_TAIL_PAID',
            '逐单尾款已打款但快照未扣减，请先核对后重新生成',
            { orderId: result.orderId }
          )
        case 'TAIL_STATE_INVALID':
          return conflict('TEAM_SETTLEMENT_TAIL_STATE', '尾款流水状态不支持团队打款', {
            orderId: result.orderId,
          })
        case 'VOUCHER_NOT_FOUND':
          return throwBadRequest('打款凭证不存在或不属于当前结算单')
        case 'ORDER_NOT_PAYABLE':
          return conflict(
            'TEAM_SETTLEMENT_ORDER_NOT_PAYABLE',
            '订单已删除或不存在，无法打款',
            { orderId: result.orderId }
          )
        case 'DEDUCTION_CONFLICT':
          return conflict(
            'TEAM_SETTLEMENT_DEDUCTION_CONFLICT',
            '驳回扣减对应的应退任务已被其他结算单结案'
          )
        default:
          return conflict('TEAM_SETTLEMENT_PAY_FAILED', '团队尾款打款登记失败，请稍后重试')
      }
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
   * 批量打款（P3）：逐单复用单张打款事务与校验；支持每单独立凭证或共用凭证。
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
      sharedVoucher?: { voucherId?: string; voucherNo?: string }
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
    const sharedVoucherId = String(input.sharedVoucher?.voucherId || '').trim()
    const sharedVoucherNo = String(input.sharedVoucher?.voucherNo || '').trim()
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

      const voucherId = String(item.voucherId || '').trim() || sharedVoucherId
      const voucherNo = String(item.voucherNo || '').trim() || sharedVoucherNo
      if (!voucherId || !voucherNo) {
        results.push({
          id,
          settlementNo: settlement.settlementNo,
          ok: false,
          outcome: 'failed',
          reason: 'VOUCHER_REQUIRED',
          message: '打款凭证与流水号均为必填',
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
   * 共用凭证上传（P3）：一次上传为该批次多张结算单各写一条同文件凭证，
   * 供批量打款选择「共用同一凭证与流水号」。
   */
  async uploadTeamTailSharedVoucher(
    batchId: string,
    ids: string[],
    input: Omit<UploadVoucherInput, 'scope' | 'itemId'>,
    operator: SettlementOperator
  ): Promise<{ items: Array<Record<string, unknown>>; insertedCount: number }> {
    assertAdmin(operator)
    const targetIds = [...new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))]
    if (targetIds.length === 0) throwBadRequest('请选择需要共用凭证的结算单')
    if (targetIds.length > MAX_TEAM_TAIL_BATCH) {
      throwBadRequest(`单次最多为 ${MAX_TEAM_TAIL_BATCH} 张结算单上传共用凭证`)
    }

    const settlements = await listTeamTailSettlementsByBatch(batchId)
    const byId = new Map(settlements.map((row) => [row.id, row]))
    const results: Array<Record<string, unknown>> = []
    let insertedCount = 0

    for (const id of targetIds) {
      const settlement = byId.get(id)
      if (!settlement) {
        results.push({ id, ok: false, voucherId: '', reused: false, message: '不属于该批次' })
        continue
      }
      if (settlement.status === 'paid' || settlement.status === 'no_payment') {
        results.push({
          id,
          ok: false,
          voucherId: '',
          reused: false,
          message: settlement.status === 'paid' ? '已打款，无需凭证' : '无需打款，无需凭证',
        })
        continue
      }

      const existing = await readSettlementVoucherByHash(
        'team_tail_payout',
        settlement.sourceBatchId,
        id,
        input.fileHash
      )
      if (existing) {
        results.push({ id, ok: true, voucherId: existing.id, reused: true })
        continue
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
          results.push({ id, ok: true, voucherId: replay.id, reused: true })
        } else {
          results.push({ id, ok: false, voucherId: '', reused: false, message: '凭证写入冲突' })
        }
        continue
      }
      insertedCount += 1
      results.push({ id, ok: true, voucherId, reused: false })
    }

    return { items: results, insertedCount }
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

    const yuanFromCents = (cents: number | string | null | undefined): string =>
      centsToYuan(Number(cents) || 0)
    const yuanFromDecimal = (value: number | string | null | undefined): string => {
      const amount = Number(value)
      return Number.isFinite(amount) ? amount.toFixed(2) : ''
    }
    const dateTime = (value: string | Date | null | undefined): string => toBeijingText(value)
    const maskPhone = (phone?: string): string => {
      const value = String(phone || '')
      if (value.length < 7) return '-'
      return `${value.slice(0, 3)}****${value.slice(-4)}`
    }
    const kindText = (kind: string): string => {
      if (kind === 'qualified') return '合格'
      if (kind === 'rejected') return '驳回'
      if (kind === 'pending') return '未到期'
      if (kind === 'exception') return '异常'
      return kind
    }
    const parseLabels = (value: string): string[] => {
      if (!value) return []
      try {
        const parsed = JSON.parse(value) as unknown
        return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [value]
      } catch {
        return [value]
      }
    }
    const statusText = (status: string): string => {
      if (status === 'confirmed') return '已确认'
      if (status === 'paid') return '已打款'
      if (status === 'no_payment') return '无需打款'
      return '待确认'
    }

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

    const noteLine = escapeCsv(
      '口径说明：客户信息与订单金额为导出时点回查订单表所得，金额类为快照口径；券商备注为复合码订单 orders.remark 的导出时点值，非复合码订单留空；时间为北京时间（UTC+8）；空值表示无可取值。'
    )

    interface Bucket {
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
    const emptyBucket = (): Bucket => ({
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
    })
    const total = emptyBucket()

    const addItem = (bucket: Bucket, row: string[], item: (typeof items)[number], orderPrice: number): void => {
      bucket.orderRows.push(row)
      bucket.orderCount += 1
      if (item.kind === 'qualified') bucket.qualifiedCount += 1
      else if (item.kind === 'rejected') bucket.rejectedCount += 1
      else if (item.kind === 'pending') bucket.pendingCount += 1
      else bucket.exceptionCount += 1
      bucket.productPrice += orderPrice
      bucket.prepayCents += Number(prepayMap.get(item.orderId)) || 0
      bucket.tailCents += Number(item.snapshotTailCents) || 0
      bucket.paidPrepayCents += Number(item.paidPrepayCents) || 0
      bucket.paidTailCents += Number(item.paidTailDeductionCents) || 0
      bucket.refundedCents += Number(item.refundedCents) || 0
      bucket.offsetRecoveredCents += Number(item.offsetRecoveredCents) || 0
      bucket.deductionCents += Number(item.deductionCents) || 0
      bucket.netCents += Number(item.netCents) || 0
    }

    const sumRow = (
      bucket: Bucket,
      cells: { batchNo: string; settlementNo: string; team: string; anchor: string; remark: string }
    ): string[] => [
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

    const lines: string[] = [noteLine, header.map(escapeCsv).join(',')]

    settlements.forEach((settlement) => {
      const bucket = emptyBucket()
      const teamItems = items.filter((item) => item.teamSettlementId === settlement.id)
      teamItems.forEach((item) => {
        const order = orderMap.get(item.orderId)
        const prepayCents = Number(prepayMap.get(item.orderId)) || 0
        const productName = item.productNameSnapshot || order?.productName || ''
        const optionLabel = String(order?.optionLabel || '').trim()
        const productText = buildProductOptionText(productName, optionLabel)
        const remarks = parseLabels(item.exceptionLabels)
        // 留痕：预付未打款、全额并入尾款结算的订单，避免与「漏算预付」混淆
        if (Number(item.prepayRolledIntoTailCents) > 0) {
          remarks.push(`未付预付并入尾款 ${yuanFromCents(item.prepayRolledIntoTailCents)}`)
        }
        if (!order) remarks.push('订单数据缺失')
        else if (Number(order.deleted) === 1) remarks.push('订单已删除')
        const orderPrice = Number(order?.productPrice) || 0
        const row = [
          batch.batchNo,
          settlement.settlementNo,
          item.teamNameSnapshot || settlement.teamNameSnapshot,
          item.orderId,
          productText,
          order?.userName || '',
          maskPhone(order?.userPhone),
          dateTime(order?.createdAt),
          dateTime(item.completedAtSnapshot),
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
          remarks.join('、'),
          isCompoundOrderRow(order) ? String(order?.remark || '').trim() : '',
        ]
        addItem(bucket, row, item, orderPrice)
      })

      bucket.orderRows.forEach((row) => lines.push(row.map(escapeCsv).join(',')))
      const snapshotNetCents = Number(settlement.netAmountCents) || 0
      const adjustmentCents = Number(settlement.adjustmentCents) || 0
      const carryInCents = Number(settlement.carryInCents) || 0
      const computedNetCents = bucket.netCents + adjustmentCents - carryInCents
      const balanced = computedNetCents === snapshotNetCents
      const remark = [
        `结算状态 ${statusText(settlement.status)}`,
        `明细净额 ${centsToYuan(bucket.netCents)}`,
        `快照净额 ${centsToYuan(snapshotNetCents)}`,
        `调整 ${centsToYuan(adjustmentCents)}`,
        `抵扣往期 ${centsToYuan(carryInCents)}`,
        `实付 ${centsToYuan(Number(settlement.paidAmountCents) || 0)}`,
        `校验${balanced ? '通过' : `不一致（快照为 ${centsToYuan(snapshotNetCents)}）`}（明细 ${centsToYuan(bucket.netCents)} + 调整 ${centsToYuan(adjustmentCents)} - 抵扣往期 ${centsToYuan(carryInCents)} = ${centsToYuan(computedNetCents)}）`,
      ].join('；')
      lines.push(
        sumRow(bucket, {
          batchNo: batch.batchNo,
          settlementNo: settlement.settlementNo,
          team: settlement.teamNameSnapshot,
          anchor: '团队小计',
          remark,
        })
          .map(escapeCsv)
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
        sumRow(total, {
          batchNo: batch.batchNo,
          settlementNo: '合计',
          team: '全批合计',
          anchor: '合计',
          remark: '',
        })
          .map(escapeCsv)
          .join(',')
      )
    }

    return `\uFEFF${lines.join('\n')}\n`
  }


  /**
   * 团队尾款打款凭证：复用 settlement_vouchers，scope=team_tail_payout。
   * 已打款/无需打款后不再允许上传；同文件哈希幂等返回已有记录。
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
      if (replay) return { voucher: mapVoucher(replay), reused: true }
      conflict('VOUCHER_CONFLICT', '凭证写入冲突，请重试')
    }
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

  /**
   * 平台应付聚合：预付/尾款已打款，按打款日 + 经理 + 团队 + 类型实时生成虚拟批次。
   * 只读，不写 settlement_batches。
   */
  async listCommissionPaidBatches(
    query: CommissionPaidBatchQuery,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const page = Math.max(1, query.page || 1)
    const pageSize = Math.min(100, Math.max(1, query.pageSize || 20))
    const result = await listCommissionPaidBatches({ ...query, page, pageSize })
    return {
      list: result.list.map((row) => this.toCommissionPaidBatchView(row)),
      total: result.total,
      page,
      pageSize,
    }
  }

  async listCommissionPaidBatchItems(
    query: CommissionPaidBatchItemQuery,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    if (query.settleStage !== 'prepay' && query.settleStage !== 'tail') {
      throwBadRequest('结算类型不合法')
    }
    const rows = await listCommissionPaidBatchItems(query)
    return {
      list: rows.map((row) => ({
        settlementId: row.settlementId,
        orderId: row.orderId,
        settleStage: row.settleStage,
        settleStageText: row.settleStage === 'tail' ? '尾款' : '预付',
        amountCents: Number(row.amountCents) || 0,
        payeeNameSnapshot: row.payeeNameSnapshot,
        payeePhoneSnapshot: maskPhone(row.payeePhoneSnapshot),
        productNameSnapshot: row.productNameSnapshot,
        managerNameSnapshot: row.managerNameSnapshot,
        teamName: row.teamName,
        operatorName: row.operatorName,
        operatorRole: row.operatorRole,
        remark: row.remark,
        paidAt: row.paidAt,
      })),
    }
  }

  /** 导出某个虚拟批次的明细，与列表展示口径一致 */
  async exportCommissionPaidBatchCsv(
    query: CommissionPaidBatchItemQuery,
    operator: SettlementOperator
  ): Promise<string> {
    assertAdmin(operator)
    if (query.settleStage !== 'prepay' && query.settleStage !== 'tail') {
      throwBadRequest('结算类型不合法')
    }
    const rows = await listCommissionPaidBatchItems(query)
    const header = [
      '打款日期',
      '类型',
      '经理',
      '团队',
      '订单号',
      '用户姓名',
      '手机号',
      '产品',
      '金额(元)',
      '操作人',
      '备注',
    ]
    const lines = rows.map((row) =>
      [
        toBeijingText(row.paidAt),
        row.settleStage === 'tail' ? '尾款' : '预付',
        row.managerNameSnapshot,
        row.teamName,
        row.orderId,
        row.payeeNameSnapshot,
        maskPhone(row.payeePhoneSnapshot),
        row.productNameSnapshot,
        centsToYuan(Number(row.amountCents) || 0),
        row.operatorName,
        row.remark,
      ]
        .map(escapeCsv)
        .join(',')
    )
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${lines.join('\n')}\n`
  }

  private toCommissionPaidBatchView(row: {
    payDate: string
    settleStage: string
    managerId: string
    managerNameSnapshot: string
    teamName: string
    itemCount: number | string
    amountCents: number | string
    paidAt: string
    operatorNames: string
  }): Record<string, unknown> {
    const stageText = row.settleStage === 'tail' ? '尾款' : '预付'
    const batchNo = `${stageText}-${row.payDate.replace(/-/g, '')}-${
      row.teamName || row.managerNameSnapshot || '未归属'
    }`
    return {
      id: commissionPaidBatchId(row),
      batchNo,
      source: 'commission',
      settleStage: row.settleStage,
      settleStageText: stageText,
      managerId: row.managerId,
      managerNameSnapshot: row.managerNameSnapshot,
      teamName: row.teamName,
      payDate: row.payDate,
      status: 'paid',
      itemCount: Number(row.itemCount) || 0,
      paidItemCount: Number(row.itemCount) || 0,
      totalPayableCents: Number(row.amountCents) || 0,
      amountCents: Number(row.amountCents) || 0,
      paidAt: row.paidAt,
      createdAt: row.paidAt,
      operatorNames: row.operatorNames ? row.operatorNames.split(',') : [],
    }
  }

  async getReconciliation(
    params: SettlementReconciliationParams,
    operator: SettlementOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const result = await getSettlementReconciliation(params)
    return { ...result }
  }
}

export const settlementService = new SettlementService()
