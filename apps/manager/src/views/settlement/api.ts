/**
 * 线下结算接口封装（经理端）
 *
 * 金额字段一律使用整数分（*Cents）；创建批次必须携带 Idempotency-Key。
 */
import { get, getBlob, post, put } from '@promo/shared/utils/request'
import type {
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
