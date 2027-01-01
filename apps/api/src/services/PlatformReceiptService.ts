import { randomBytes, randomUUID } from 'node:crypto'
import { AppError, HttpStatus, throwBadRequest, throwForbidden, throwNotFound } from '@promo/shared'
import {
  adjustPlatformReceiptAmount,
  computeManagerDueAmount,
  insertPlatformReceipt,
  insertSettlementVoucher,
  listPlatformReceiptAdjustments,
  listPlatformReceipts,
  listPlatformReceiptsForExport,
  readManager,
  readPlatformReceipt,
  readPlatformReceiptByPeriod,
  readPlatformReceiptVouchers,
  readSettlementVoucher,
  readSettlementVoucherByHash,
  recalculatePlatformReceiptDue,
  registerPlatformReceiptPayment,
  reviewPlatformReceipt,
  type PlatformReceiptListParams,
  type PlatformReceiptExportCursor,
  type PlatformReceiptRow,
} from '../data/index.js'
import { RECEIPT_STATUS } from '../data/platformReceipt.js'
import { toCsvLine, UTF8_BOM } from '../utils/csv.js'
import { toVoucherApiUrl } from '../utils/settlementVoucherStorage.js'
import { formatBeijingDateTime } from '../utils/timezone.js'
import { toBeijingText } from '../data/utils.js'
import { strictYuanToCents as toCents } from '../utils/moneyDualWrite.js'
import type { SettlementOperator } from './SettlementService.js'

/**
 * 平台资金台账 · 应收侧（经理 → 平台）
 *
 * 与旧批次 funding 的区别：
 * - 独立载体 platform_receipts，不写 settlement_batches / settlement_items；
 * - 应缴金额由系统按周期内审核通过订单渠道价合计计算，允许管理员调整并留痕；
 * - 默认 unregistered（应缴未登记），必须经理登记 + 平台确认后才算已到账；
 * - 凭证 scope = receipt_funding，沿用私有目录与鉴权下载。
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export type ReceiptStatus = 'unregistered' | 'registered' | 'confirmed'

/** 应收操作人：在结算操作人基础上补充展示名，用于调整留痕 */
export type ReceiptOperator = SettlementOperator & { name?: string }

export interface EnsureReceiptInput {
  managerId: string
  periodStart: string
  periodEnd: string
  remark?: string
}

export interface ReceiptListQuery {
  managerId?: string
  status?: string
  keyword?: string
  periodStart?: string
  periodEnd?: string
  page?: number
  pageSize?: number
}

export interface RegisterPaymentInput {
  amount?: string | number
  amountCents?: number
  paidAccount: string
  paidVoucherNo?: string
  voucherId?: string
}

export interface AdjustAmountInput {
  amount?: string | number
  amountCents?: number
  remark?: string
}

export interface UploadReceiptVoucherInput {
  storageKey: string
  fileName: string
  mime: string
  size: number
  fileHash: string
}

export const RECEIPT_STATUS_TEXT: Record<ReceiptStatus, string> = {
  unregistered: '应缴未登记',
  registered: '已登记待确认',
  confirmed: '已确认到账',
}

function assertAdmin(operator: ReceiptOperator): void {
  if (operator.role !== 'admin') throwForbidden('仅平台管理员可执行该操作')
}

function assertReceiptAccess(receipt: PlatformReceiptRow, operator: ReceiptOperator): void {
  if (operator.role === 'admin') return
  if (receipt.managerId !== operator.id) {
    throwForbidden('无权查看其他经理的应收单')
  }
}

function conflict(reason: string, message: string, details: Record<string, unknown> = {}): never {
  throw new AppError(message, HttpStatus.CONFLICT, HttpStatus.CONFLICT, { reason, ...details })
}

function normalizeDate(value: string, label: string): string {
  const trimmed = String(value || '').trim().slice(0, 10)
  if (!DATE_PATTERN.test(trimmed)) throwBadRequest(`${label}格式应为 YYYY-MM-DD`)
  return trimmed
}

function formatNow(): string {
  return formatBeijingDateTime(new Date())
}

function buildReceiptNo(): string {
  const date = formatNow().slice(0, 10).replace(/-/g, '')
  return `SK${date}${randomBytes(4).toString('hex').toUpperCase()}`
}

function mapReceipt(row: PlatformReceiptRow): Record<string, unknown> {
  const status = (row.status as ReceiptStatus) || 'unregistered'
  return {
    ...row,
    source: 'receipt',
    status,
    statusText: RECEIPT_STATUS_TEXT[status] || status,
    systemDueAmountCents: Number(row.systemDueAmountCents) || 0,
    grossAmountCents: Number(row.grossAmountCents) || 0,
    refundAmountCents: Number(row.refundAmountCents) || 0,
    reversalAmountCents: Number(row.reversalAmountCents) || 0,
    offsetAmountCents: Number(row.offsetAmountCents) || 0,
    dueAmountCents: Number(row.dueAmountCents) || 0,
    orderCount: Number(row.orderCount) || 0,
    paidAmountCents:
      row.paidAmountCents === null || row.paidAmountCents === undefined
        ? null
        : Number(row.paidAmountCents),
    version: Number(row.version) || 1,
  }
}

function mapVoucher(row: {
  id: string
  fileUrl: string
  fileName: string
  mime: string
  size: number | string
  uploadedBy: string
  uploadedAt: string
}): Record<string, unknown> {
  return { ...row, scope: 'receipt_funding', size: Number(row.size) || 0 }
}

function centsToYuan(cents: number): string {
  return (cents / 100).toFixed(2)
}

/**
 * 金额口径说明（产品已定，落定不改）：应收单上的应缴金额一律是「当前净应收」——
 * 永远反映最新净额，只对合格订单按周期取数，退款 / 冲正 / 抵扣不按周期截止时间过滤，
 * 因此周期结束后发生的冲减也会实时反映在金额里，需要历史点位请查调整留痕。
 */
export const RECEIPT_AMOUNT_SCOPE_NOTE =
  '当前净应收：含周期后发生的退款、冲正与抵扣'

/** 应收导出每批读取条数：分批读、分批写，不在内存里拼整个文件 */
const RECEIPT_EXPORT_BATCH_SIZE = 500

/** 应收导出表头：列与顺序与历史导出一致，金额列在表头标注口径 */
const RECEIPT_CSV_HEADER = [
  '收款单号',
  '经理',
  '团队',
  '周期开始',
  '周期结束',
  '订单数',
  '渠道价合计(元)',
  '退款冲减(元)',
  '冲正冲减(元)',
  '抵扣冲减(元)',
  '系统应缴(生成时快照,元)',
  '当前净应收(元)',
  '已收金额(元)',
  '状态',
  '付款账户',
  '付款凭证号',
  '登记时间',
  '确认时间',
  '备注',
]

type PlatformReceiptExportRow = Awaited<ReturnType<typeof listPlatformReceiptsForExport>>[number]

function buildPlatformReceiptCsvLine(row: PlatformReceiptExportRow): string {
  return toCsvLine([
    row.receiptNo,
    row.managerNameSnapshot,
    row.teamName,
    row.periodStart,
    row.periodEnd,
    Number(row.orderCount) || 0,
    centsToYuan(Number(row.grossAmountCents) || 0),
    centsToYuan(Number(row.refundAmountCents) || 0),
    centsToYuan(Number(row.reversalAmountCents) || 0),
    centsToYuan(Number(row.offsetAmountCents) || 0),
    centsToYuan(Number(row.systemDueAmountCents) || 0),
    centsToYuan(Number(row.dueAmountCents) || 0),
    row.paidAmountCents === null ? '' : centsToYuan(Number(row.paidAmountCents) || 0),
    RECEIPT_STATUS_TEXT[row.status as ReceiptStatus] || row.status,
    row.paidAccount,
    row.paidVoucherNo,
    toBeijingText(row.registeredAt),
    toBeijingText(row.confirmedAt),
    row.remark,
  ])
}

/**
 * 应收导出：游标分批取数，逐批产出文本块。
 * 全量导出不设条数上限——超过旧版 5000 条的筛选结果会完整导出，不再静默缺行。
 */
async function* buildPlatformReceiptsCsv(
  params: PlatformReceiptListParams
): AsyncIterable<string> {
  const headerChunk = `${UTF8_BOM}${toCsvLine(RECEIPT_CSV_HEADER)}`
  let emitted = false
  let cursor: PlatformReceiptExportCursor | null = null
  while (true) {
    const rows = await listPlatformReceiptsForExport(params, cursor, RECEIPT_EXPORT_BATCH_SIZE)
    if (rows.length === 0) break
    let chunk = emitted ? '' : headerChunk
    emitted = true
    for (const row of rows) {
      chunk += buildPlatformReceiptCsvLine(row)
    }
    yield chunk
    if (rows.length < RECEIPT_EXPORT_BATCH_SIZE) break
    const last = rows[rows.length - 1]
    cursor = { periodStart: last.periodStart, createdAt: last.createdAt, id: last.id }
  }
  // 无数据时也要给出一份「只有表头」的 CSV
  if (!emitted) yield headerChunk
}

export class PlatformReceiptService {
  /** 新建（或幂等返回）某经理某周期的应收单 */
  async ensureReceipt(
    input: EnsureReceiptInput,
    operator: ReceiptOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const managerId = String(input.managerId || '').trim()
    if (!managerId) throwBadRequest('请选择经理')
    const periodStart = normalizeDate(input.periodStart, '周期开始日期')
    const periodEnd = normalizeDate(input.periodEnd, '周期结束日期')
    if (periodStart > periodEnd) throwBadRequest('周期开始日期不能晚于结束日期')

    const existing = await readPlatformReceiptByPeriod(managerId, periodStart, periodEnd)
    if (existing) {
      return { ...(await this.buildDetail(existing)), replayed: true }
    }

    const manager = await readManager(managerId)
    if (!manager) throwNotFound('经理不存在')

    const due = await computeManagerDueAmount({ managerId, periodStart, periodEnd })
    const id = `rcp_${randomUUID()}`
    const result = await insertPlatformReceipt({
      id,
      receiptNo: buildReceiptNo(),
      managerId,
      managerNameSnapshot: String(manager.name || '').trim().slice(0, 200),
      teamName: String(manager.teamName || '').trim().slice(0, 100),
      periodStart,
      periodEnd,
      systemDueAmountCents: due.amountCents,
      grossAmountCents: due.grossAmountCents,
      refundAmountCents: due.refundAmountCents,
      reversalAmountCents: due.reversalAmountCents,
      offsetAmountCents: due.offsetAmountCents,
      orderCount: due.orderCount,
      createdBy: operator.id,
      remark: String(input.remark || '').trim().slice(0, 500),
      idempotencyKey: `receipt:${managerId}:${periodStart}:${periodEnd}`,
    })
    if (!result.ok) {
      const replay = await readPlatformReceiptByPeriod(managerId, periodStart, periodEnd)
      if (replay) return { ...(await this.buildDetail(replay)), replayed: true }
      if (result.reason === 'DUPLICATE_OVERLAP') {
        const period = result.conflict
        conflict(
          'RECEIPT_PERIOD_OVERLAP',
          period
            ? `与现有应收单 ${period.periodStart}～${period.periodEnd} 重叠，同一经理的应收周期不能相交`
            : '与现有应收单周期重叠，同一经理的应收周期不能相交',
          period ? { conflictReceiptNo: period.receiptNo, conflictPeriodStart: period.periodStart, conflictPeriodEnd: period.periodEnd } : {}
        )
      }
      if (result.reason === 'DUPLICATE_NO') {
        conflict('RECEIPT_NO_CONFLICT', '收款单号生成冲突，请重试')
      }
      conflict('RECEIPT_EXISTS', '该经理周期已存在应收单')
    }

    const created = await readPlatformReceipt(id)
    if (!created) throwNotFound('应收单创建后未能读取，请刷新重试')
    return { ...(await this.buildDetail(created)), replayed: false }
  }

  async list(
    query: ReceiptListQuery,
    operator: ReceiptOperator
  ): Promise<{ list: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
    const managerId = operator.role === 'admin' ? query.managerId : operator.id
    const page = Math.max(1, query.page || 1)
    const pageSize = Math.min(100, Math.max(1, query.pageSize || 20))
    const result = await listPlatformReceipts({
      managerId,
      status: query.status,
      keyword: query.keyword,
      periodStart: query.periodStart,
      periodEnd: query.periodEnd,
      page,
      pageSize,
    })
    return { list: result.list.map(mapReceipt), total: result.total, page, pageSize }
  }

  async getDetail(id: string, operator: ReceiptOperator): Promise<Record<string, unknown>> {
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')
    assertReceiptAccess(receipt, operator)
    return this.buildDetail(receipt)
  }

  /** 人工调整应缴金额，仅「应缴未登记」可调，调整前后值留痕（留痕注明当前净应收口径） */
  async adjustAmount(
    id: string,
    input: AdjustAmountInput,
    operator: ReceiptOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const amountCents =
      input.amountCents !== undefined && input.amountCents !== null
        ? Number.isSafeInteger(input.amountCents) && input.amountCents >= 0
          ? input.amountCents
          : null
        : toCents(input.amount)
    if (amountCents === null) throwBadRequest('应缴金额格式不正确')

    const result = await adjustPlatformReceiptAmount({
      receiptId: id,
      toAmountCents: amountCents,
      adjustmentId: `pra_${randomUUID()}`,
      operatorId: operator.id,
      operatorName: operator.name || operator.id,
      remark:
        String(input.remark || '').trim().slice(0, 500) ||
        `人工调整（口径：${RECEIPT_AMOUNT_SCOPE_NOTE}）`,
    })
    if (!result.ok) {
      if (result.reason === 'NOT_FOUND') throwNotFound('应收单不存在')
      conflict('RECEIPT_NOT_UNREGISTERED', '仅「应缴未登记」的应收单可以调整金额')
    }
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')
    return { ...(await this.buildDetail(receipt)), changed: result.changed }
  }

  /** 系统重算应缴金额（仅未登记），变化时同样留痕（留痕注明当前净应收口径） */
  async recalculate(id: string, operator: ReceiptOperator): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')
    if (receipt.status !== RECEIPT_STATUS.UNREGISTERED) {
      conflict('RECEIPT_NOT_UNREGISTERED', '仅「应缴未登记」的应收单可以重算金额')
    }
    const due = await computeManagerDueAmount({
      managerId: receipt.managerId,
      periodStart: receipt.periodStart,
      periodEnd: receipt.periodEnd,
    })
    const result = await recalculatePlatformReceiptDue({
      receiptId: id,
      systemDueAmountCents: due.amountCents,
      grossAmountCents: due.grossAmountCents,
      refundAmountCents: due.refundAmountCents,
      reversalAmountCents: due.reversalAmountCents,
      offsetAmountCents: due.offsetAmountCents,
      orderCount: due.orderCount,
      adjustmentId: `pra_${randomUUID()}`,
      operatorId: operator.id,
      operatorName: operator.name || operator.id,
      remark: `系统重算（口径：${RECEIPT_AMOUNT_SCOPE_NOTE}）`,
    })
    if (!result.ok) {
      if (result.reason === 'NOT_FOUND') throwNotFound('应收单不存在')
      conflict('RECEIPT_NOT_UNREGISTERED', '仅「应缴未登记」的应收单可以重算金额')
    }
    const latest = await readPlatformReceipt(id)
    if (!latest) throwNotFound('应收单不存在')
    return { ...(await this.buildDetail(latest)), changed: result.changed }
  }

  /** 经理登记付款：unregistered → registered，等待平台确认 */
  async registerPayment(
    id: string,
    input: RegisterPaymentInput,
    operator: ReceiptOperator
  ): Promise<Record<string, unknown>> {
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')
    assertReceiptAccess(receipt, operator)

    const amountCents =
      input.amountCents !== undefined && input.amountCents !== null
        ? Number.isSafeInteger(input.amountCents) && input.amountCents >= 0
          ? input.amountCents
          : null
        : toCents(input.amount)
    if (amountCents === null || amountCents <= 0) {
      throwBadRequest('付款金额格式不正确')
    }
    if (receipt.status === RECEIPT_STATUS.REGISTERED) {
      if (Number(receipt.paidAmountCents) === amountCents) {
        return this.buildDetail(receipt)
      }
      conflict('INVALID_RECEIPT_STATUS', '该应收单已登记付款，等待平台确认')
    }
    if (receipt.status === RECEIPT_STATUS.CONFIRMED) {
      conflict('RECEIPT_ALREADY_CONFIRMED', '该应收单已确认到账，不能重复登记')
    }

    const due = Number(receipt.dueAmountCents) || 0
    if (amountCents !== due) {
      const diffCents = amountCents - due
      const diffYuan = centsToYuan(Math.abs(diffCents))
      const direction = diffCents > 0 ? '多付' : '少付'
      conflict(
        'AMOUNT_MISMATCH',
        `经理端向平台付款须一次付清，登记金额必须等于应缴 ${centsToYuan(due)} 元；当前${direction} ${diffYuan} 元`,
        {
          dueAmountCents: due,
          actualAmountCents: amountCents,
          diffAmountCents: diffCents,
        }
      )
    }

    const paidAccount = String(input.paidAccount || '').trim().slice(0, 200)
    if (!paidAccount) throwBadRequest('请填写付款账户摘要')

    if (input.voucherId) {
      const voucher = await readSettlementVoucher(input.voucherId)
      if (!voucher || voucher.scope !== 'receipt_funding' || voucher.batchId !== id) {
        throwBadRequest('付款凭证无效或不属于当前应收单')
      }
    }

    const ok = await registerPlatformReceiptPayment({
      receiptId: id,
      amountCents,
      paidAccount,
      paidVoucherNo: String(input.paidVoucherNo || '').trim().slice(0, 100),
      voucherId: String(input.voucherId || '').trim().slice(0, 100),
      operatorId: operator.id,
    })
    if (!ok) {
      const latest = await readPlatformReceipt(id)
      if (latest && latest.status === RECEIPT_STATUS.REGISTERED) {
        return this.buildDetail(latest)
      }
      conflict('INVALID_RECEIPT_STATUS', '应收单状态已变化，请刷新后重试')
    }
    const latest = await readPlatformReceipt(id)
    if (!latest) throwNotFound('应收单不存在')
    return this.buildDetail(latest)
  }

  /** 平台确认/驳回到账（仅管理员） */
  async reviewPayment(
    id: string,
    action: 'approve' | 'reject',
    remark: string,
    operator: ReceiptOperator
  ): Promise<Record<string, unknown>> {
    assertAdmin(operator)
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')

    const trimmedRemark = String(remark || '').trim().slice(0, 500)
    if (action === 'reject' && !trimmedRemark) {
      throwBadRequest('驳回时必须填写原因')
    }
    if (receipt.status === RECEIPT_STATUS.CONFIRMED && action === 'approve') {
      return this.buildDetail(receipt)
    }
    if (receipt.status !== RECEIPT_STATUS.REGISTERED) {
      conflict('INVALID_RECEIPT_STATUS', '仅「已登记待确认」的应收单可以复核')
    }

    const result = await reviewPlatformReceipt({
      receiptId: id,
      action,
      operatorId: operator.id,
      remark: trimmedRemark,
    })
    if (result !== 'ok') {
      const latest = await readPlatformReceipt(id)
      if (latest?.status === RECEIPT_STATUS.CONFIRMED && action === 'approve') {
        return this.buildDetail(latest)
      }
      conflict('INVALID_RECEIPT_STATUS', '应收单状态已变化，请刷新后重试')
    }
    const latest = await readPlatformReceipt(id)
    if (!latest) throwNotFound('应收单不存在')
    return this.buildDetail(latest)
  }

  /** 上传收款凭证：scope 固定 receipt_funding，复用 settlement_vouchers 去重 */
  async uploadVoucher(
    id: string,
    input: UploadReceiptVoucherInput,
    operator: ReceiptOperator
  ): Promise<{ voucher: Record<string, unknown>; reused: boolean }> {
    const receipt = await readPlatformReceipt(id)
    if (!receipt) throwNotFound('应收单不存在')
    assertReceiptAccess(receipt, operator)
    if (receipt.status === RECEIPT_STATUS.CONFIRMED) {
      conflict('INVALID_RECEIPT_STATUS', '该应收单已确认到账，不能再上传凭证')
    }

    const scope = 'receipt_funding'
    const existing = await readSettlementVoucherByHash(scope, id, '', input.fileHash)
    if (existing) return { voucher: mapVoucher(existing), reused: true }

    const voucherId = randomUUID()
    const result = await insertSettlementVoucher({
      id: voucherId,
      scope,
      batchId: id,
      itemId: '',
      fileUrl: toVoucherApiUrl(voucherId),
      storageKey: input.storageKey,
      fileHash: input.fileHash,
      fileName: input.fileName.slice(0, 255),
      mime: input.mime.slice(0, 100),
      size: input.size,
      uploadedBy: operator.id,
    })
    if (!result.ok) {
      const replay = await readSettlementVoucherByHash(scope, id, '', input.fileHash)
      if (replay) return { voucher: mapVoucher(replay), reused: true }
      conflict('VOUCHER_CONFLICT', '凭证写入冲突，请重试')
    }
    const voucher = await readSettlementVoucher(voucherId)
    if (!voucher) throwNotFound('凭证写入后未能读取，请刷新重试')
    return { voucher: mapVoucher(voucher), reused: false }
  }

  /** 鉴权下载：必须是 receipt_funding 凭证，且对对应应收单有访问权 */
  async getVoucherForDownload(
    voucherId: string,
    operator: ReceiptOperator
  ): Promise<{ storageKey: string; fileName: string; mime: string }> {
    const voucher = await readSettlementVoucher(voucherId)
    if (!voucher || voucher.scope !== 'receipt_funding') throwNotFound('凭证不存在')
    const receipt = await readPlatformReceipt(voucher.batchId)
    if (!receipt) throwNotFound('应收单不存在')
    assertReceiptAccess(receipt, operator)
    return { storageKey: voucher.storageKey, fileName: voucher.fileName, mime: voucher.mime }
  }

  /**
   * 应收列表导出（仅管理员）：全量导出不设条数上限，按 (periodStart, createdAt, id) 游标
   * 分批读取并逐批产出文本块，由控制器流式写回，不再静默截断在 5000 条。
   * 金额口径见 RECEIPT_AMOUNT_SCOPE_NOTE（当前净应收，含周期后发生的退款、冲正与抵扣）。
   */
  async exportCsv(query: ReceiptListQuery, operator: ReceiptOperator): Promise<AsyncIterable<string>> {
    assertAdmin(operator)
    return buildPlatformReceiptsCsv({
      managerId: query.managerId,
      status: query.status,
      keyword: query.keyword,
      periodStart: query.periodStart,
      periodEnd: query.periodEnd,
    })
  }

  private async buildDetail(receipt: PlatformReceiptRow): Promise<Record<string, unknown>> {
    const [adjustments, vouchers] = await Promise.all([
      listPlatformReceiptAdjustments(receipt.id),
      readPlatformReceiptVouchers(receipt.id),
    ])
    return {
      receipt: mapReceipt(receipt),
      adjustments: adjustments.map((row) => ({
        ...row,
        fromAmountCents: Number(row.fromAmountCents) || 0,
        toAmountCents: Number(row.toAmountCents) || 0,
      })),
      vouchers: vouchers.map(mapVoucher),
    }
  }
}

export const platformReceiptService = new PlatformReceiptService()
