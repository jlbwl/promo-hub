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
  readTeamTailPreview,
  type TeamTailPreviewResult,
  type SettlementBatchRow,
  type SettlementItemRow,
  type SettlementVoucherRow,
  type SettlementBatchListParams,
  type SettlementItemListParams,
  type SettlementReconciliationParams,
} from '../data/index.js'
import { formatMySQLDateTime } from '../data/utils.js'
import { toVoucherApiUrl } from '../utils/settlementVoucherStorage.js'

/** 单批最多订单数，避免一次事务过大 */
export const MAX_BATCH_ITEMS = 500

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
  role: 'admin' | 'manager' | 'user' | 'employee'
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
      batch.fundingRegisteredAt,
      batch.fundingConfirmedAt,
      batch.createdAt,
      batch.completedAt,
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
      '收款人',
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
        row.payeePhoneSnapshot,
        row.payeeAccountSnapshot,
        row.productNameSnapshot,
        centsToYuan(Number(row.grossAmountCents) || 0),
        centsToYuan(Number(row.payableAmountCents) || 0),
        centsToYuan(Number(row.paidAmountCents) || 0),
        row.status,
        row.paymentMethod,
        row.payoutVoucherNo,
        row.paidAt,
        row.confirmedAt,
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
    return readTeamTailPreview(batch)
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
      '已付尾款扣减(元)',
      '驳回单数',
      '驳回单已付预付(元)',
      '已退款(元)',
      '抵扣回收(元)',
      '驳回单扣减(元)',
      '未到期笔数',
      '异常笔数',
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
        centsToYuan(team.paidTailDeductionCents),
        team.rejectedCount,
        centsToYuan(team.rejectedPaidPrepayCents),
        centsToYuan(team.refundedCents),
        centsToYuan(team.offsetRecoveredCents),
        centsToYuan(team.rejectedDeductionCents),
        team.pendingCount,
        team.exceptionCount,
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
      centsToYuan(preview.totals.paidTailDeductionCents),
      preview.totals.rejectedCount,
      centsToYuan(preview.totals.rejectedPaidPrepayCents),
      centsToYuan(preview.totals.refundedCents),
      centsToYuan(preview.totals.offsetRecoveredCents),
      centsToYuan(preview.totals.rejectedDeductionCents),
      preview.totals.pendingCount,
      preview.totals.exceptionCount,
      centsToYuan(preview.totals.netAmountCents),
      '',
    ]
      .map(escapeCsv)
      .join(',')
    return `\uFEFF${header.map(escapeCsv).join(',')}\n${[...lines, totalLine].join('\n')}\n`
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
        payeePhoneSnapshot: row.payeePhoneSnapshot,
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
      '收款人',
      '手机号',
      '产品',
      '金额(元)',
      '操作人',
      '备注',
    ]
    const lines = rows.map((row) =>
      [
        row.paidAt,
        row.settleStage === 'tail' ? '尾款' : '预付',
        row.managerNameSnapshot,
        row.teamName,
        row.orderId,
        row.payeeNameSnapshot,
        row.payeePhoneSnapshot,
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
