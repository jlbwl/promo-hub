import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatCents } from '@promo/shared/utils/helpers'
import {
  SETTLEMENT_BATCH_STATUS,
  SETTLEMENT_ERROR_MESSAGES,
  SETTLEMENT_ITEM_STATUS,
} from '@promo/shared/utils/constants'

interface SettlementErrorLike {
  code?: number
  data?: { reason?: string; [key: string]: unknown }
}

/** 从后端 409 的 details.reason 取用户可读文案 */
export function resolveSettlementError(error: unknown, fallback: string): string {
  const err = error as SettlementErrorLike
  const reason = typeof err?.data?.reason === 'string' ? err.data.reason : ''
  if (reason && SETTLEMENT_ERROR_MESSAGES[reason]) return SETTLEMENT_ERROR_MESSAGES[reason]
  return getErrorMessage(error, fallback) || fallback
}

export function showSettlementError(error: unknown, fallback: string): string {
  const message = resolveSettlementError(error, fallback)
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

/** 批次是否可取消：已取消/已完成不可取消；已有打款未确认或已确认到账的明细也不可取消 */
export function cancelBlockedReason(batch: {
  status: string
  paidItemCount: number
  confirmedItemCount: number
}): string {
  if (['canceled', 'completed'].includes(batch.status)) return '批次已结束，不能取消'
  if ((Number(batch.confirmedItemCount) || 0) > 0) return '批次内已有确认到账的明细，不能取消'
  if ((Number(batch.paidItemCount) || 0) > (Number(batch.confirmedItemCount) || 0)) {
    return '批次内已有打款未确认的明细，不能取消'
  }
  return ''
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
