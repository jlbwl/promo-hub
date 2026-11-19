/**
 * 线下结算接口封装（管理端）
 *
 * 金额字段一律使用整数分（*Cents）；管理员可跨团队操作，
 * 复核收款、确认到账、取消批次、对账汇总为管理员独占。
 */
import { get, getBlob, post, put } from '@promo/shared/utils/request'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
  SettlementReconciliation,
  SettlementVoucher,
} from '@promo/shared/types'

export interface BatchListResult {
  list: SettlementBatch[]
  total: number
  page: number
  pageSize: number
}

export async function fetchBatches(params: {
  managerId?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page: number
  pageSize: number
}): Promise<BatchListResult> {
  const res = await get<BatchListResult>('/settlement/batches', params)
  return res.data
}

export async function fetchBatchDetail(id: string): Promise<SettlementBatchDetail> {
  const res = await get<SettlementBatchDetail>(`/settlement/batches/${id}`)
  return res.data
}

/** 上传凭证（可代经理补录；也可作为打款凭证） */
export async function uploadVoucher(
  batchId: string,
  file: File,
  scope: 'batch_funding' | 'item_payout',
  itemId?: string
): Promise<SettlementVoucher> {
  const form = new FormData()
  form.append('file', file)
  form.append('scope', scope)
  if (itemId) form.append('itemId', itemId)
  const res = await post<SettlementVoucher>(`/settlement/batches/${batchId}/vouchers`, form)
  return res.data
}

/** 代经理登记「经理→平台」付款 */
export async function registerFunding(
  batchId: string,
  payload: {
    amountCents: number
    fundingAccount: string
    fundingVoucherNo?: string
    voucherId?: string
  }
): Promise<SettlementBatchDetail> {
  const res = await put<SettlementBatchDetail>(`/settlement/batches/${batchId}/funding`, payload)
  return res.data
}

/** 复核收款：approve 通过 / reject 驳回（驳回必须填原因） */
export async function reviewFunding(
  batchId: string,
  action: 'approve' | 'reject',
  remark: string
): Promise<SettlementBatchDetail> {
  const res = await put<SettlementBatchDetail>(`/settlement/batches/${batchId}/funding/confirm`, {
    action,
    remark,
  })
  return res.data
}

/** 登记「平台→推广者」打款（支持部分打款） */
export async function payItem(
  itemId: string,
  payload: {
    amountCents: number
    paymentMethod?: string
    payoutVoucherNo?: string
    paidAt?: string
    voucherId?: string
  }
): Promise<{ item: SettlementItem; batch: SettlementBatch | null }> {
  const res = await put<{ item: SettlementItem; batch: SettlementBatch | null }>(
    `/settlement/items/${itemId}/pay`,
    payload
  )
  return res.data
}

/** 确认到账（仅管理员），触发订单 settled */
export async function confirmItem(
  itemId: string
): Promise<{ item: SettlementItem; batchStatus: string; batch: SettlementBatch | null }> {
  const res = await put<{ item: SettlementItem; batchStatus: string; batch: SettlementBatch | null }>(
    `/settlement/items/${itemId}/confirm`
  )
  return res.data
}

/** 取消批次（仅管理员），订单释放回 approved */
export async function cancelBatch(
  batchId: string,
  reason: string
): Promise<SettlementBatchDetail & { releasedOrders: number }> {
  const res = await post<SettlementBatchDetail & { releasedOrders: number }>(
    `/settlement/batches/${batchId}/cancel`,
    { reason }
  )
  return res.data
}

/** 对账汇总（仅管理员） */
export async function fetchReconciliation(params: {
  managerId?: string
  startDate?: string
  endDate?: string
}): Promise<SettlementReconciliation> {
  const res = await get<SettlementReconciliation>('/settlement/reconciliation', params)
  return res.data
}

export async function downloadVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/settlement/vouchers/${voucherId}/download`)
}

export async function exportBatchCsv(batchId: string): Promise<Blob> {
  return getBlob(`/settlement/batches/${batchId}/export`)
}

export async function exportItemsCsv(params: {
  managerId?: string
  batchId?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
}): Promise<Blob> {
  return getBlob('/settlement/items/export', params)
}

export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  // Safari 在点击后立即释放 blob URL 可能中断下载，延迟释放
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
