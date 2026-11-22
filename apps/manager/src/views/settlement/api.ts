/**
 * 线下结算接口封装（经理端）
 *
 * 金额字段一律使用整数分（*Cents）；创建批次必须携带 Idempotency-Key。
 */
import { get, getBlob, post, put } from '@promo/shared/utils/request'
import type {
  PlatformReceiptDetail,
  PlatformReceiptListResult,
  PlatformReceiptVoucher,
  SettlementBatch,
  SettlementBatchDetail,
  SettlementCandidate,
  SettlementItem,
  SettlementVoucher,
} from '@promo/shared/types'

export interface CandidateListResult {
  list: SettlementCandidate[]
  total: number
}

export interface BatchListResult {
  list: SettlementBatch[]
  total: number
  page: number
  pageSize: number
}

export interface ItemListResult {
  list: SettlementItem[]
  total: number
  page: number
  pageSize: number
}

/** 可入批订单 */
export async function fetchCandidates(params: {
  keyword?: string
  page: number
  pageSize: number
}): Promise<CandidateListResult> {
  const res = await get<CandidateListResult>('/settlement/candidates', params)
  return res.data
}

/** 创建批次（orderIds 去重由服务端处理，金额由服务端按 productPrice 快照） */
export async function createBatch(
  orderIds: string[],
  remark: string,
  idempotencyKey: string
): Promise<SettlementBatchDetail & { replayed?: boolean }> {
  const res = await post<SettlementBatchDetail & { replayed?: boolean }>(
    '/settlement/batches',
    { orderIds, remark },
    { headers: { 'Idempotency-Key': idempotencyKey } }
  )
  return res.data
}

/** 批次列表 */
export async function fetchBatches(params: {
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

/** 批次详情（含明细与凭证） */
export async function fetchBatchDetail(id: string): Promise<SettlementBatchDetail> {
  const res = await get<SettlementBatchDetail>(`/settlement/batches/${id}`)
  return res.data
}

/** 上传凭证：scope=batch_funding（经理→平台）或 item_payout（平台→推广者） */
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

/** 登记「经理→平台」付款 */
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

/** 撤销批次：仅本经理创建、尚未登记付款且未被平台复核通过的批次 */
export async function cancelBatch(
  batchId: string,
  reason: string
): Promise<SettlementBatchDetail> {
  const res = await post<SettlementBatchDetail>(`/settlement/batches/${batchId}/cancel`, {
    reason,
  })
  return res.data
}

/** 登记「平台→推广者」打款（支持部分打款，累计不超过应付） */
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

/** 凭证鉴权下载：必须走 blob，不能当静态 URL 直接打开 */
export async function downloadVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/settlement/vouchers/${voucherId}/download`)
}

/** 批次对账单导出（CSV） */
export async function exportBatchCsv(batchId: string): Promise<Blob> {
  return getBlob(`/settlement/batches/${batchId}/export`)
}

/** 明细导出（CSV） */
export async function exportItemsCsv(params: {
  batchId?: string
  status?: string
  keyword?: string
  startDate?: string
  endDate?: string
}): Promise<Blob> {
  return getBlob('/settlement/items/export', params)
}

/** 触发浏览器下载并释放 blob URL */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

// ============ 应缴平台（应收收款单，platform_receipts） ============

export async function fetchPlatformReceipts(params: {
  status?: string
  periodStart?: string
  periodEnd?: string
  page: number
  pageSize: number
}): Promise<PlatformReceiptListResult> {
  const res = await get<PlatformReceiptListResult>('/settlement/receipts', params)
  return res.data
}

export async function fetchPlatformReceiptDetail(id: string): Promise<PlatformReceiptDetail> {
  const res = await get<PlatformReceiptDetail>(`/settlement/receipts/${id}`)
  return res.data
}

/** 上传收款凭证（scope 固定 receipt_funding，由后端按应收单绑定） */
export async function uploadReceiptVoucher(
  receiptId: string,
  file: File
): Promise<PlatformReceiptVoucher> {
  const form = new FormData()
  form.append('file', file)
  const res = await post<PlatformReceiptVoucher>(`/settlement/receipts/${receiptId}/vouchers`, form)
  return res.data
}

/** 登记向平台付款：unregistered → registered，等待平台确认 */
export async function registerReceiptPayment(
  receiptId: string,
  payload: {
    amountCents: number
    paidAccount: string
    paidVoucherNo?: string
    voucherId?: string
  }
): Promise<PlatformReceiptDetail> {
  const res = await put<PlatformReceiptDetail>(`/settlement/receipts/${receiptId}/pay`, payload)
  return res.data
}

export async function downloadReceiptVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/settlement/receipts/vouchers/${voucherId}/download`)
}
