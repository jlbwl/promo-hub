/**
 * 线下结算接口封装（管理端）
 *
 * 金额字段一律使用整数分（*Cents）；管理员可跨团队操作，
 * 复核收款、确认到账、对账汇总为管理员独占。
 */
import { get, getBlob, post, put } from '@promo/shared/utils/request'
import type {
  CommissionPaidBatchItem,
  CommissionPaidBatchListResult,
  PlatformLedgerOverview,
  PlatformReceiptDetail,
  PlatformReceiptListResult,
  PlatformReceiptVoucher,
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
  SettlementReconciliation,
  SettlementVoucher,
  TeamTailPreviewResult,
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

/** 平台应付虚拟批次：预付/尾款已打款，只读聚合 */
export async function fetchCommissionPaidBatches(params: {
  managerId?: string
  stage?: string
  keyword?: string
  startDate?: string
  endDate?: string
  page: number
  pageSize: number
}): Promise<CommissionPaidBatchListResult> {
  const res = await get<CommissionPaidBatchListResult>('/settlement/commission-batches', params)
  return res.data
}

export async function fetchCommissionPaidBatchItems(params: {
  payDate: string
  settleStage: string
  managerId: string
  teamName: string
}): Promise<{ list: CommissionPaidBatchItem[] }> {
  const res = await get<{ list: CommissionPaidBatchItem[] }>(
    '/settlement/commission-batches/items',
    params
  )
  return res.data
}

export async function exportCommissionPaidBatchCsv(params: {
  payDate: string
  settleStage: string
  managerId: string
  teamName: string
}): Promise<Blob> {
  return getBlob('/settlement/commission-batches/export', params)
}

export async function fetchBatchDetail(id: string): Promise<SettlementBatchDetail> {
  const res = await get<SettlementBatchDetail>(`/settlement/batches/${id}`)
  return res.data
}

/** 团队尾款预览：复核通过批次的只读聚合，不生成结算单 */
export async function fetchTeamTailPreview(batchId: string): Promise<TeamTailPreviewResult> {
  const res = await get<TeamTailPreviewResult>(
    `/settlement/batches/${batchId}/team-tail-preview`
  )
  return res.data
}

/** 导出团队尾款预览（团队版，不含渠道/经理/账号信息） */
export async function exportTeamTailPreviewCsv(batchId: string): Promise<Blob> {
  return getBlob(`/settlement/batches/${batchId}/team-tail-preview/export`)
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

// ============ 平台应收（经理 → 平台，platform_receipts） ============

export interface ReceiptQueryParams {
  managerId?: string
  status?: string
  keyword?: string
  periodStart?: string
  periodEnd?: string
  page?: number
  pageSize?: number
}

export async function fetchPlatformReceipts(
  params: ReceiptQueryParams
): Promise<PlatformReceiptListResult> {
  const res = await get<PlatformReceiptListResult>('/settlement/receipts', params)
  return res.data
}

export async function fetchPlatformReceiptDetail(id: string): Promise<PlatformReceiptDetail> {
  const res = await get<PlatformReceiptDetail>(`/settlement/receipts/${id}`)
  return res.data
}

/** 新建应收单：同经理同周期幂等返回已有单 */
export async function createPlatformReceipt(payload: {
  managerId: string
  periodStart: string
  periodEnd: string
  remark?: string
}): Promise<PlatformReceiptDetail> {
  const res = await post<PlatformReceiptDetail>('/settlement/receipts', payload)
  return res.data
}

/** 人工调整应缴金额（后端写调整留痕） */
export async function adjustPlatformReceiptAmount(
  id: string,
  payload: { amountCents: number; remark?: string }
): Promise<PlatformReceiptDetail> {
  const res = await put<PlatformReceiptDetail>(`/settlement/receipts/${id}/amount`, payload)
  return res.data
}

/** 按审核通过订单重算应缴金额 */
export async function recalculatePlatformReceipt(id: string): Promise<PlatformReceiptDetail> {
  const res = await post<PlatformReceiptDetail>(`/settlement/receipts/${id}/recalculate`)
  return res.data
}

/** 登记经理付款（管理员可代登记） */
export async function registerPlatformReceiptPayment(
  id: string,
  payload: {
    amountCents: number
    paidAccount: string
    paidVoucherNo?: string
    voucherId?: string
  }
): Promise<PlatformReceiptDetail> {
  const res = await put<PlatformReceiptDetail>(`/settlement/receipts/${id}/pay`, payload)
  return res.data
}

/** 平台确认/驳回到账（驳回必须填原因） */
export async function reviewPlatformReceipt(
  id: string,
  action: 'approve' | 'reject',
  remark: string
): Promise<PlatformReceiptDetail> {
  const res = await put<PlatformReceiptDetail>(`/settlement/receipts/${id}/confirm`, {
    action,
    remark,
  })
  return res.data
}

export async function uploadPlatformReceiptVoucher(
  id: string,
  file: File
): Promise<PlatformReceiptVoucher> {
  const form = new FormData()
  form.append('file', file)
  const res = await post<PlatformReceiptVoucher>(`/settlement/receipts/${id}/vouchers`, form)
  return res.data
}

export async function exportPlatformReceiptsCsv(params: ReceiptQueryParams): Promise<Blob> {
  return getBlob('/settlement/receipts/export', params)
}

export async function downloadPlatformReceiptVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/settlement/receipts/vouchers/${voucherId}/download`)
}

// ============ 净额对账（应收 − 应付，按经理/团队汇总） ============

export interface LedgerQueryParams {
  managerId?: string
  keyword?: string
  startDate?: string
  endDate?: string
}

export async function fetchPlatformLedger(
  params: LedgerQueryParams
): Promise<PlatformLedgerOverview> {
  const res = await get<PlatformLedgerOverview>('/settlement/ledger', params)
  return res.data
}

/** 按来源导出：应收 / 应付各一份 */
export async function exportPlatformLedgerCsv(
  params: LedgerQueryParams & { source: 'receivable' | 'payable' }
): Promise<Blob> {
  return getBlob('/settlement/ledger/export', params)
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
