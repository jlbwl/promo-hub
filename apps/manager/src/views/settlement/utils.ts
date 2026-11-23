import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatCents } from '@promo/shared/utils/helpers'
import {
  resolveSettlementErrorMessage,
  SETTLEMENT_BATCH_STATUS,
  SETTLEMENT_ITEM_STATUS,
  type SettlementErrorAction,
} from '@promo/shared/utils/constants'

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

/** 统一错误提示（返回文案，便于调用方同时清空 loading） */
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

/** 分转元展示（两位小数） */
export { formatCents }

/** 明细剩余应付（分） */
export function remainingCents(item: { payableAmountCents: number; paidAmountCents: number }): number {
  return Math.max(0, (Number(item.payableAmountCents) || 0) - (Number(item.paidAmountCents) || 0))
}

/** 批次是否还能上传凭证（已结束的批次不允许） */
export function canUploadVoucher(status: string): boolean {
  return !['canceled', 'completed'].includes(status)
}

/** 批次是否处于「待登记付款」 */
export function canRegisterFunding(status: string): boolean {
  return status === 'pending_funding'
}

/** 手机号脱敏（快照字段可能为空） */
export function maskPhoneText(phone?: string): string {
  const value = String(phone || '')
  if (value.length < 7) return value || '-'
  return `${value.slice(0, 3)}****${value.slice(-4)}`
}
