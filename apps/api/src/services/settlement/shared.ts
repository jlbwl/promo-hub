import { createHash } from 'node:crypto'
import { AppError, HttpStatus, throwForbidden } from '@promo/shared'
import type {
  SettlementBatchListParams,
  SettlementBatchRow,
  SettlementItemListParams,
  SettlementItemRow,
  SettlementVoucherRow,
} from '../../data/index.js'
import { formatMySQLDateTime } from '../../data/utils.js'
import { strictYuanToCents as toCents } from '../../utils/moneyDualWrite.js'
import { maskPhone } from '../../utils/phone.js'

/** 单批最多订单数，避免一次事务过大 */
export const MAX_BATCH_ITEMS = 500

/** 团队尾款批量确认/打款单次上限 */
export const MAX_TEAM_TAIL_BATCH = 200

/** 团队尾款订单明细导出单次上限（超限返回业务错误，不截断） */
export const MAX_TEAM_TAIL_EXPORT_ROWS = 5000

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

/**
 * 金额入参 → 整数分：amountCents 优先，其次是 amount（走 moneyDualWrite 严格版，
 * 负数 / 3 位小数 / 非数字一律返回 null，由调用方转 400）。
 */
export function parseMoney(input: { amount?: string | number; amountCents?: number }): number | null {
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

export function conflict(
  reason: string,
  message: string,
  details: Record<string, unknown> = {}
): never {
  throw new AppError(message, HttpStatus.CONFLICT, HttpStatus.CONFLICT, { reason, ...details })
}

export function assertAdmin(operator: SettlementOperator): void {
  if (operator.role !== 'admin') {
    throwForbidden('仅平台管理员可执行该操作')
  }
}

export function assertBatchAccess(batch: SettlementBatchRow, operator: SettlementOperator): void {
  if (operator.role === 'admin') return
  if (batch.managerId !== operator.id) {
    throwForbidden('无权操作其他经理的结算批次')
  }
}

export function formatNow(): string {
  return formatMySQLDateTime(new Date()) || ''
}

export function normalizeDateTime(value?: string): string {
  return formatMySQLDateTime(value || new Date()) || formatNow()
}

export function mapBatch(row: SettlementBatchRow): Record<string, unknown> {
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

export function mapItem(row: SettlementItemRow): Record<string, unknown> {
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

export function mapVoucher(row: SettlementVoucherRow): Record<string, unknown> {
  return { ...row, size: Number(row.size) || 0 }
}

export function centsToYuan(cents: number): string {
  return (cents / 100).toFixed(2)
}
