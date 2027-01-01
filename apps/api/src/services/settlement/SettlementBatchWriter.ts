import { randomUUID } from 'node:crypto'
import { AppError, HttpStatus, throwBadRequest, throwForbidden, throwNotFound } from '@promo/shared'
import {
  cancelSettlementBatch,
  createSettlementBatchTx,
  readManager,
  readOrdersForSettlement,
  readSettlementBatch,
  readSettlementBatchByIdempotencyKey,
  readSettlementCandidates,
  readSettlementItemsByBatch,
  readSettlementVoucher,
  registerSettlementFunding,
  reviewSettlementFunding,
  type SettlementBatchRow,
} from '../../data/index.js'
import { resolveChannelPriceCents } from '../../utils/channelPrice.js'
import { strictYuanToCents as toCents } from '../../utils/moneyDualWrite.js'
import {
  BATCH_STATUS,
  ITEM_STATUS,
  MAX_BATCH_ITEMS,
  assertAdmin,
  assertBatchAccess,
  computeCreateRequestHash,
  conflict,
  formatNow,
  parseMoney,
  type CandidateQuery,
  type CreateBatchInput,
  type FundingInput,
  type SettlementOperator,
} from './shared.js'

/** 建批次失败时在事务结果上定位订单用的字段 */
type CreateBatchFailure = Extract<
  Awaited<ReturnType<typeof createSettlementBatchTx>>,
  { ok: false }
>

/** 批次详情读取口：写侧只依赖读侧的详情投影，不直接读库 */
export interface BatchDetailReader {
  getBatchDetail(batchId: string, operator: SettlementOperator): Promise<Record<string, unknown>>
}

/** 建批入参归一化与入参校验：订单集合去重、上限、幂等键、备注与请求指纹 */
function normalizeCreateInput(input: CreateBatchInput): {
  orderIds: string[]
  idempotencyKey: string
  remark: string
  requestHash: string
} {
  const orderIds = [
    ...new Set((input.orderIds || []).map((id) => String(id).trim()).filter(Boolean)),
  ]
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
  return {
    orderIds,
    idempotencyKey,
    remark,
    requestHash: computeCreateRequestHash(orderIds, remark),
  }
}

/** 订单可入批校验：存在性、归属、同一经理、状态、是否已在其他批次 */
async function loadEligibleOrders(
  orderIds: string[],
  operator: SettlementOperator
): Promise<Array<Awaited<ReturnType<typeof readOrdersForSettlement>>[number]>> {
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
      (order) => !['approved', 'pending_payment', 'settled', 'rejected'].includes(order.status)
    )
    .map((order) => order.id)
  if (notEligible.length > 0) {
    conflict('ORDER_NOT_ELIGIBLE', '存在状态不是「已通过 / 待发放 / 已结算 / 已驳回」的订单', {
      orderIds: notEligible,
    })
  }
  const alreadyInBatch = orders.filter((order) => !!order.payoutBatchId).map((order) => order.id)
  if (alreadyInBatch.length > 0) {
    conflict('ORDER_ALREADY_IN_BATCH', '存在已加入其他批次的订单', { orderIds: alreadyInBatch })
  }
  return orders
}

/** 逐单生成结算明细快照：gross=放单价、fee=渠道价−放单价、payable=渠道价 */
function buildBatchItems(
  orders: Array<Awaited<ReturnType<typeof readOrdersForSettlement>>[number]>
): Array<{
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
}> {
  return orders.map((order) => {
    // 驳回单按 0 元计入，不产生应付；其余订单必须价格合法
    const isRejected = order.status === 'rejected'
    const priceCents = isRejected ? 0 : toCents(order.productPrice)
    if (priceCents === null) {
      conflict('INVALID_ORDER_PRICE', '存在价格非法的订单，无法生成结算金额', {
        orderId: order.id,
        productPrice: order.productPrice,
      })
    }
    // 双价口径：gross = 放单价（订单金额），fee = 渠道价 − 放单价（平台差价），payable = 渠道价（本批应收）
    // 历史订单没有渠道价时 resolve 会回退到放单价，差价 0
    const channelCents = isRejected
      ? 0
      : resolveChannelPriceCents(order.channelPriceCents, priceCents)
    const feeCents = channelCents - priceCents
    return {
      id: randomUUID(),
      orderId: order.id,
      commissionId: '',
      userId: order.userId || '',
      payeeNameSnapshot: order.userName || '',
      payeePhoneSnapshot: order.userPhone || '',
      payeeAccountSnapshot: order.fundAccount || '',
      productNameSnapshot: [order.productName, order.optionLabel]
        .filter(Boolean)
        .join(' / ')
        .slice(0, 500),
      grossAmountCents: priceCents,
      feeCents,
      payableAmountCents: channelCents,
    }
  })
}

/** 登记付款入参解析：金额（分）+ 付款账户摘要 */
function parseFundingInput(input: FundingInput): {
  amountCents: number
  fundingAccount: string
} {
  const amountCents = parseMoney(input)
  if (amountCents === null || amountCents <= 0) {
    throwBadRequest('付款金额格式不正确')
  }
  const fundingAccount = String(input.fundingAccount || '').trim().slice(0, 200)
  if (!fundingAccount) {
    throwBadRequest('请填写付款账户摘要')
  }
  return { amountCents, fundingAccount }
}

/** 幂等：同金额重复登记视为已登记，直接返回当前详情 */
function isFundingAlreadyRegistered(batch: SettlementBatchRow, amountCents: number): boolean {
  return (
    Number(batch.fundingAmountCents) === amountCents &&
    (
      [
        BATCH_STATUS.FUNDED_PENDING_REVIEW,
        BATCH_STATUS.FUNDED,
        BATCH_STATUS.PAYING,
        BATCH_STATUS.COMPLETED,
      ] as string[]
    ).includes(batch.status)
  )
}

/** 付款金额必须等于批次应付总额 */
function assertFundingAmountMatches(batch: SettlementBatchRow, amountCents: number): void {
  const expected = Number(batch.totalPayableCents) || 0
  if (amountCents !== expected) {
    conflict('AMOUNT_MISMATCH', '付款金额与批次应付总额不一致', {
      expectedAmountCents: expected,
      actualAmountCents: amountCents,
    })
  }
}

/** 付款凭证归属校验：必须属于当前批次且 scope=batch_funding */
async function assertFundingVoucher(
  voucherId: string | undefined,
  batchId: string
): Promise<void> {
  if (!voucherId) return
  const voucher = await readSettlementVoucher(voucherId)
  if (!voucher || voucher.batchId !== batchId || voucher.scope !== 'batch_funding') {
    throwBadRequest('付款凭证无效或不属于当前批次')
  }
}

/**
 * 批次创建与资金登记（写侧）：建批、登记经理付款、平台复核、经理撤销。
 * 所有金额、状态、归属校验保持原有顺序与错误码不变。
 */
export class SettlementBatchWriter {
  constructor(private readonly detailReader: BatchDetailReader) {}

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
    const { orderIds, idempotencyKey, remark, requestHash } = normalizeCreateInput(input)

    const existing = await readSettlementBatchByIdempotencyKey(idempotencyKey)
    if (existing) {
      if (existing.requestHash !== requestHash) {
        conflict('IDEMPOTENCY_KEY_REUSED', '幂等键已被不同的请求使用')
      }
      const detail = await this.detailReader.getBatchDetail(existing.id, operator)
      return { ...detail, replayed: true }
    }

    const orders = await loadEligibleOrders(orderIds, operator)

    const managerId = orders[0].managerId || ''
    const manager = managerId ? await readManager(managerId) : null
    const managerNameSnapshot = (
      manager?.teamName ||
      manager?.name ||
      orders[0].teamName ||
      ''
    ).trim()

    const items = buildBatchItems(orders)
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
      return this.resolveCreateFailure(txResult, { idempotencyKey, requestHash, operator })
    }

    const batch = await readSettlementBatchByIdempotencyKey(idempotencyKey)
    if (!batch) {
      throwNotFound('批次创建后未能读取，请刷新重试')
    }
    const detail = await this.detailReader.getBatchDetail(batch.id, operator)
    return { ...detail, batchNo: txResult.batchNo }
  }

  /** 事务失败原因 → 对外错误码；幂等重放直接回放原批次详情 */
  private async resolveCreateFailure(
    txResult: CreateBatchFailure,
    context: {
      idempotencyKey: string
      requestHash: string
      operator: SettlementOperator
    }
  ): Promise<Record<string, unknown>> {
    const orderIds = txResult.orderId ? { orderIds: [txResult.orderId] } : {}
    switch (txResult.reason) {
      case 'IDEMPOTENCY_CONFLICT': {
        const replay = await readSettlementBatchByIdempotencyKey(context.idempotencyKey)
        if (replay && replay.requestHash === context.requestHash) {
          const detail = await this.detailReader.getBatchDetail(replay.id, context.operator)
          return { ...detail, replayed: true }
        }
        return conflict('IDEMPOTENCY_KEY_REUSED', '幂等键已被不同的请求使用')
      }
      case 'BATCH_NO_CONFLICT':
        return conflict('BATCH_NO_CONFLICT', '批次号生成冲突，请重试')
      case 'BATCH_RETRY_EXHAUSTED':
        return conflict('BATCH_RETRY_EXHAUSTED', '批次创建繁忙，请稍后重试')
      case 'ORDER_ALREADY_IN_BATCH':
        return conflict('ORDER_ALREADY_IN_BATCH', '订单已被其他批次占用', orderIds)
      default:
        return conflict('ORDER_NOT_ELIGIBLE', '订单状态已变化，请刷新后重试', orderIds)
    }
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

    const { amountCents, fundingAccount } = parseFundingInput(input)

    if (batch.status !== BATCH_STATUS.PENDING_FUNDING) {
      if (isFundingAlreadyRegistered(batch, amountCents)) {
        return this.detailReader.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '当前批次状态不允许登记付款', { status: batch.status })
    }

    assertFundingAmountMatches(batch, amountCents)
    await assertFundingVoucher(input.voucherId, batchId)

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
        return this.detailReader.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '批次状态已变化，请刷新后重试')
    }
    return this.detailReader.getBatchDetail(batchId, operator)
  }

  private isFundingReviewApproved(batch: SettlementBatchRow): boolean {
    return (
      batch.status === BATCH_STATUS.FUNDED ||
      (batch.settleMode === 'manager_only' && batch.status === BATCH_STATUS.COMPLETED)
    )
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
    if (action === 'approve' && this.isFundingReviewApproved(batch)) {
      return this.detailReader.getBatchDetail(batchId, operator)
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
      if (latest && action === 'approve' && this.isFundingReviewApproved(latest)) {
        return this.detailReader.getBatchDetail(batchId, operator)
      }
      conflict('INVALID_BATCH_STATUS', '批次状态已变化，请刷新后重试')
    }
    return this.detailReader.getBatchDetail(batchId, operator)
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
    return this.detailReader.getBatchDetail(batchId, operator)
  }
}
