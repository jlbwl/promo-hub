import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatCents } from '@promo/shared/utils/helpers'
import {
  resolveSettlementErrorMessage,
  SETTLEMENT_BATCH_STATUS,
  SETTLEMENT_ITEM_STATUS,
  type SettlementErrorAction,
} from '@promo/shared/utils/constants'
import type {
  TeamTailSettlementDetail,
  TeamTailSettlementItemRecord,
} from '@promo/shared/types'

interface SettlementErrorLike {
  code?: number
  data?: { reason?: string; [key: string]: unknown }
}

/** 从后端 409 的 details.reason 取用户可读文案（写操作可传动作以区分同码多文案） */
export function resolveSettlementError(
  error: unknown,
  fallback: string,
  action?: SettlementErrorAction
): string {
  const err = error as SettlementErrorLike
  const reason = typeof err?.data?.reason === 'string' ? err.data.reason : ''
  const message = reason ? resolveSettlementErrorMessage(reason, action) : undefined
  if (message) return message
  return getErrorMessage(error, fallback) || fallback
}

export function showSettlementError(
  error: unknown,
  fallback: string,
  action?: SettlementErrorAction
): string {
  const message = resolveSettlementError(error, fallback, action)
  ElMessage.error(message)
  return message
}

export const batchStatusText = (status: string): string =>
  SETTLEMENT_BATCH_STATUS[status]?.label || status || '-'

export const batchStatusTag = (status: string) =>
  SETTLEMENT_BATCH_STATUS[status]?.tag || 'info'

export const itemStatusText = (status: string): string =>
  SETTLEMENT_ITEM_STATUS[status]?.label || status || '-'

export const itemStatusTag = (status: string) =>
  SETTLEMENT_ITEM_STATUS[status]?.tag || 'info'

export { formatCents }

/** 明细剩余应付（分） */
export function remainingCents(item: { payableAmountCents: number; paidAmountCents: number }): number {
  return Math.max(0, (Number(item.payableAmountCents) || 0) - (Number(item.paidAmountCents) || 0))
}

export function canRegisterPayout(status: string): boolean {
  return ['funded', 'paying', 'partial'].includes(status)
}

export function canUploadVoucher(status: string): boolean {
  return !['canceled', 'completed'].includes(status)
}

export function canRegisterFunding(status: string): boolean {
  return status === 'pending_funding'
}

/**
 * 移动端筛选抽屉的起止日期 → 查询区间。
 *
 * 只选一端时**必须保留其位置**：start 仍作为下界、end 仍作为上界。
 * 若用 filter(Boolean) 压缩数组，只选结束日期会被挤到下标 0，被当作开始日期，
 * 导致查询区间反转（看「某日之前」变成「某日之后」）。
 */
export function toDateRange(start: string, end: string): [string, string] | null {
  if (!start && !end) return null
  return [start, end]
}

/** 起始/结束都选了但顺序倒置（只选一端时不成立） */
export function isDateRangeReversed(start: string, end: string): boolean {
  return Boolean(start && end && start > end)
}

/** 从区间数组中提取查询参数：空字符串视为未选择，避免下发空参数 */
export function dateRangeQuery(
  range: string[] | null | undefined,
): { startDate?: string; endDate?: string } {
  return {
    startDate: range?.[0] || undefined,
    endDate: range?.[1] || undefined,
  }
}

/** Date → YYYY-MM-DD（本地时区，与 el-date-picker 的 value-format 一致） */
export function formatDateValue(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function maskPhoneText(phone?: string): string {
  const value = String(phone || '')
  if (value.length < 7) return value || '-'
  return `${value.slice(0, 3)}****${value.slice(-4)}`
}

const ORDER_KIND_CSV_TEXT: Record<string, string> = {
  qualified: '合格',
  rejected: '驳回',
  pending: '未到期',
  exception: '异常',
}

function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return `"${text.replace(/"/g, '""')}"`
}

function parseExceptionLabelsText(value: string): string {
  if (!value) return ''
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.join('、') : value
  } catch {
    return value
  }
}

/**
 * 团队尾款快照明细 → 逐订单/产品 CSV（含 BOM，Excel 直接打开不乱码）。
 * 合计行按明细求和；结算净额与调整、往期抵扣写入备注，避免与明细合计混淆。
 */
export function buildTeamTailSettlementDetailCsv(detail: TeamTailSettlementDetail): string {
  const { settlement, items } = detail
  const header = [
    '快照单号',
    '团队',
    '订单号',
    '商品',
    '类型',
    '尾款',
    '已付尾款',
    '已付预付',
    '已退款',
    '抵扣回收',
    '扣减',
    '净额',
    '备注',
  ]
  const rows: string[][] = items.map((item) => [
    settlement.settlementNo,
    item.teamNameSnapshot || settlement.teamNameSnapshot,
    item.orderId,
    item.productNameSnapshot,
    ORDER_KIND_CSV_TEXT[item.kind] || item.kind,
    formatCents(item.snapshotTailCents),
    formatCents(item.paidTailDeductionCents),
    formatCents(item.paidPrepayCents),
    formatCents(item.refundedCents),
    formatCents(item.offsetRecoveredCents),
    formatCents(item.deductionCents),
    formatCents(item.netCents),
    parseExceptionLabelsText(item.exceptionLabels),
  ])
  const sum = (pick: (item: TeamTailSettlementItemRecord) => number): number =>
    items.reduce((total, item) => total + (Number(pick(item)) || 0), 0)
  rows.push([
    '合计',
    `${items.length} 笔`,
    '',
    '',
    '',
    formatCents(sum((item) => item.snapshotTailCents)),
    formatCents(sum((item) => item.paidTailDeductionCents)),
    formatCents(sum((item) => item.paidPrepayCents)),
    formatCents(sum((item) => item.refundedCents)),
    formatCents(sum((item) => item.offsetRecoveredCents)),
    formatCents(sum((item) => item.deductionCents)),
    formatCents(sum((item) => item.netCents)),
    `结算净额 ${formatCents(settlement.netAmountCents)}；调整 ${formatCents(settlement.adjustmentCents)}；抵扣往期 ${formatCents(settlement.carryInCents)}`,
  ])
  const lines = [header, ...rows].map((row) => row.map(escapeCsvCell).join(','))
  return `\ufeff${lines.join('\r\n')}\r\n`
}
