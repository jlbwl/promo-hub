/**
 * 佣金核销接口封装（管理端）
 *
 * 金额字段一律为整数分（*Cents）；打款凭证走私有存储，下载使用 blob。
 */
import { get, getBlob, post } from '@promo/shared/utils/request'
import type {
  CommissionSettlementDetail,
  CommissionSettlementListResult,
  CommissionSettlementReport,
  CommissionSettlementVoucherView,
  OffsetSettlementResult,
  PrepayRefundTask,
  PrepayRefundTaskListResult,
  ReverseSettlementResult,
} from '@promo/shared/types'

export async function fetchSettlements(params: {
  stage?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page: number
  pageSize: number
}): Promise<CommissionSettlementListResult> {
  const res = await get<CommissionSettlementListResult>('/admin/commissions/settlements', params)
  return res.data
}

export async function fetchSettlementReport(params: {
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
}): Promise<CommissionSettlementReport> {
  const res = await get<CommissionSettlementReport>(
    '/admin/commissions/settlements/report',
    params
  )
  return res.data
}

export async function fetchSettlementDetail(id: string): Promise<CommissionSettlementDetail> {
  const res = await get<CommissionSettlementDetail>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}`
  )
  return res.data
}

export async function markSettlementPaid(
  id: string,
  payload: { remark?: string; voucherId?: string }
): Promise<{
  settlementId: string
  orderId: string
  status: 'paid'
  paidAt: string
  settled: boolean
}> {
  const res = await post<{
    settlementId: string
    orderId: string
    status: 'paid'
    paidAt: string
    settled: boolean
  }>(`/admin/commissions/settlements/${encodeURIComponent(id)}/mark-paid`, payload)
  return res.data
}

export async function cancelPrepay(
  id: string,
  remark?: string
): Promise<{ settlementId: string; orderId: string; status: string; changed: boolean }> {
  const res = await post<{ settlementId: string; orderId: string; status: string; changed: boolean }>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}/cancel`,
    { remark }
  )
  return res.data
}

export async function restorePrepay(
  id: string,
  remark?: string
): Promise<{ settlementId: string; orderId: string; status: string; changed: boolean }> {
  const res = await post<{ settlementId: string; orderId: string; status: string; changed: boolean }>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}/restore`,
    { remark }
  )
  return res.data
}

export async function reverseSettlement(
  id: string,
  payload: { refundNo: string; amountCents: number; refundedAt: string; remark?: string }
): Promise<ReverseSettlementResult> {
  const res = await post<ReverseSettlementResult>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}/reverse`,
    payload
  )
  return res.data
}

export async function offsetSettlement(
  id: string,
  payload: { offsetOrderId: string; remark?: string }
): Promise<OffsetSettlementResult> {
  const res = await post<OffsetSettlementResult>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}/offset`,
    payload
  )
  return res.data
}

export async function uploadSettlementVoucher(
  id: string,
  file: File
): Promise<CommissionSettlementVoucherView> {
  const form = new FormData()
  form.append('file', file)
  const res = await post<CommissionSettlementVoucherView>(
    `/admin/commissions/settlements/${encodeURIComponent(id)}/vouchers`,
    form
  )
  return res.data
}

export async function downloadCommissionVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/admin/commissions/vouchers/${encodeURIComponent(voucherId)}/download`)
}

/** 审核驳回生成的预付款应退款任务 */
export async function fetchPrepayRefunds(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<PrepayRefundTaskListResult> {
  const res = await get<PrepayRefundTaskListResult>('/admin/commissions/prepay-refunds', params)
  return res.data
}

export async function registerPrepayRefund(
  taskId: string,
  payload: { refundNo: string; refundedAt: string; remark?: string }
): Promise<PrepayRefundTask> {
  const res = await post<PrepayRefundTask>(
    `/admin/commissions/prepay-refunds/${encodeURIComponent(taskId)}/refund`,
    payload
  )
  return res.data
}

export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
