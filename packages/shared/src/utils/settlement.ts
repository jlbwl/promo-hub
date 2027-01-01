/**
 * 线下结算公共能力：批次凭证上传/下载、经理付款登记、结算错误提示。
 *
 * admin 与 manager 曾各自维护同一份实现（api.ts / utils.ts），逻辑逐字相同、
 * 只有注释措辞不同；这里收敛为唯一实现，两端只做再导出，避免后续修补单边漂移。
 */
import { ElMessage } from 'element-plus'
import { getErrorMessage } from './errors.js'
import { resolveSettlementErrorMessage, type SettlementErrorAction } from './constants.js'
import { getBlob, post, put } from './request.js'
import type { SettlementBatchDetail, SettlementVoucher } from '../types/index.js'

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

/** 凭证鉴权下载：必须走 blob，不能当静态 URL 直接打开 */
export async function downloadVoucher(voucherId: string): Promise<Blob> {
  return getBlob(`/settlement/vouchers/${voucherId}/download`)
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

/** 登记「经理→平台」付款（金额必须等于批次应付总额） */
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
