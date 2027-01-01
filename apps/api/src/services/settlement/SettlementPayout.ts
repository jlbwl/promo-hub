import { randomUUID } from 'node:crypto'
import { throwBadRequest, throwNotFound } from '@promo/shared'
import {
  applySettlementItemPayment,
  commissionPaidBatchId,
  confirmSettlementItem,
  getSettlementReconciliation,
  insertSettlementVoucher,
  listCommissionPaidBatchItems,
  listCommissionPaidBatches,
  listSettlementBatches,
  listSettlementItems,
  listSettlementItemsForExport,
  readSettlementBatch,
  readSettlementItem,
  readSettlementItemsByBatch,
  readSettlementVoucher,
  readSettlementVoucherByHash,
  readSettlementVouchersByBatch,
  type SettlementBatchRow,
  type SettlementItemExportCursor,
  type SettlementItemListParams,
  type SettlementItemRow,
  type SettlementReconciliationParams,
  type SettlementVoucherRow,
} from '../../data/index.js'
import { toBeijingText } from '../../data/utils.js'
import { escapeCsvCell, toCsvLine, UTF8_BOM } from '../../utils/csv.js'
import { maskPhone } from '../../utils/phone.js'
import { toVoucherApiUrl } from '../../utils/settlementVoucherStorage.js'
import {
  BATCH_STATUS,
  ITEM_STATUS,
  assertAdmin,
  assertBatchAccess,
  centsToYuan,
  conflict,
  mapBatch,
  mapItem,
  mapVoucher,
  normalizeDateTime,
  parseMoney,
  type BatchListQuery,
  type CommissionPaidBatchItemQuery,
  type CommissionPaidBatchQuery,
  type ItemListQuery,
  type PayItemInput,
  type SettlementOperator,
  type UploadVoucherInput,
} from './shared.js'

/** 明细导出每批读取条数：分批读、分批写，不在内存里拼整个文件 */
const ITEM_EXPORT_BATCH_SIZE = 500

/** 明细导出表头：列与顺序与历史导出一致 */
const SETTLEMENT_ITEMS_CSV_HEADER = [
  '批次号',
  '订单号',
  '用户姓名',
  '手机号',
  '收款账号',
  '产品',
  '订单金额(元)',
  '差价(元)',
  '应付金额(元)',
  '已付金额(元)',
  '明细状态',
  '打款方式',
  '打款凭证号',
  '打款时间',
  '到账确认时间',
]

type SettlementItemExportRow = Awaited<ReturnType<typeof listSettlementItemsForExport>>[number]

function buildSettlementItemCsvLine(row: SettlementItemExportRow): string {
  return toCsvLine([
    row.batchNo,
    row.orderId,
    row.payeeNameSnapshot,
    maskPhone(row.payeePhoneSnapshot),
    row.payeeAccountSnapshot,
    row.productNameSnapshot,
    centsToYuan(Number(row.grossAmountCents) || 0),
    centsToYuan(Number(row.feeCents) || 0),
    centsToYuan(Number(row.payableAmountCents) || 0),
    centsToYuan(Number(row.paidAmountCents) || 0),
    row.status,
    row.paymentMethod,
    row.payoutVoucherNo,
    toBeijingText(row.paidAt),
    toBeijingText(row.confirmedAt),
  ])
}

/**
 * 明细导出：游标分批取数，逐批产出文本块。
 * 全量导出不设条数上限——超过旧版 5000 条的筛选结果会完整导出，不再静默缺行。
 */
async function* buildSettlementItemsCsv(
  params: SettlementItemListParams
): AsyncIterable<string> {
  const headerChunk = `${UTF8_BOM}${toCsvLine(SETTLEMENT_ITEMS_CSV_HEADER)}`
  let emitted = false
  let cursor: SettlementItemExportCursor | null = null
  while (true) {
    const rows = await listSettlementItemsForExport(params, cursor, ITEM_EXPORT_BATCH_SIZE)
    if (rows.length === 0) break
    let chunk = emitted ? '' : headerChunk
    emitted = true
    for (const row of rows) {
      chunk += buildSettlementItemCsvLine(row)
    }
    yield chunk
    if (rows.length < ITEM_EXPORT_BATCH_SIZE) break
    const last = rows[rows.length - 1]
    cursor = { createdAt: last.createdAt, id: last.id }
  }
  // 无数据时也要给出一份「只有表头」的 CSV
  if (!emitted) yield headerChunk
}

/** 明细打款前置校验：状态、批次资金到位、剩余可付金额 */
function assertItemPayable(
  item: SettlementItemRow,
  batch: SettlementBatchRow,
  amountCents: number
): void {
  if (item.status === ITEM_STATUS.CONFIRMED) {
    conflict('ITEM_ALREADY_CONFIRMED', '该笔已确认到账，不能重复打款')
  }
  if (![ITEM_STATUS.PENDING, ITEM_STATUS.FAILED].includes(item.status as 'pending' | 'failed')) {
    conflict('INVALID_ITEM_STATUS', '当前明细状态不允许登记打款', { status: item.status })
  }
  if (
    ![BATCH_STATUS.FUNDED, BATCH_STATUS.PAYING, BATCH_STATUS.PARTIAL].includes(
      batch.status as 'funded' | 'paying' | 'partial'
    )
  ) {
    conflict('BATCH_NOT_FUNDED', '批次尚未确认收到经理款项，不能登记打款', {
      status: batch.status,
    })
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
}

/** 打款凭证归属校验：必须属于当前批次、当前明细、scope=item_payout */
async function assertItemPayoutVoucher(
  voucherId: string | undefined,
  item: SettlementItemRow
): Promise<void> {
  if (!voucherId) return
  const voucher = await readSettlementVoucher(voucherId)
  if (
    !voucher ||
    voucher.batchId !== item.batchId ||
    voucher.scope !== 'item_payout' ||
    voucher.itemId !== item.id
  ) {
    throwBadRequest('打款凭证无效或不属于当前明细')
  }
}

/**
 * 结算读侧与明细资金动作。
 * 只做批次/明细的读取、打款登记、到账确认、凭证与导出，不改批次资金登记与复核。
 */
export class SettlementPayout {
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
      // 批次级只展示「经理 → 平台」付款凭证；团队凭证按团队在结算单列表/详情中返回
      vouchers: vouchers.filter((voucher) => voucher.scope === 'batch_funding').map(mapVoucher),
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
    assertItemPayable(item, batch, amountCents)
    await assertItemPayoutVoucher(input.voucherId, item)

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
        conflict('ORDER_STATE_CONFLICT', '订单已驳回、已删除或已不在本批次，无法确认到账')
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
    return `\uFEFF${header.map(escapeCsvCell).join(',')}\n${line.map(escapeCsvCell).join(',')}\n`
  }

  /**
   * 导出明细 CSV（全量，不截断）：按 (createdAt, id) 游标分批读取，逐批产出文本块，
   * 由控制器流式写回，不在内存里拼整个文件。
   * 鉴权与筛选条件在这里同步收敛后再返回生成器，保证出错时还没开始写响应体。
   */
  async exportItemsCsv(
    query: ItemListQuery,
    operator: SettlementOperator
  ): Promise<AsyncIterable<string>> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    return buildSettlementItemsCsv({
      batchId: query.batchId,
      managerId,
      status: query.status,
      keyword: query.keyword,
      startDate: query.startDate,
      endDate: query.endDate,
    })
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
        .map(escapeCsvCell)
        .join(',')
    )
    return `\uFEFF${header.map(escapeCsvCell).join(',')}\n${lines.join('\n')}\n`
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
