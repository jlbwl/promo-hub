import { formatCents } from '@promo/shared/utils/helpers'
import {
  SETTLEMENT_BATCH_STATUS,
  SETTLEMENT_ITEM_STATUS,
} from '@promo/shared/utils/constants'

// 结算错误文案解析与提示与管理端共用一份（已下沉 packages/shared）
export { resolveSettlementError, showSettlementError } from '@promo/shared/utils/settlement'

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
