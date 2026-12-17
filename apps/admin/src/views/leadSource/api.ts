/**
 * AI 获客线索明细（管理端）
 *
 * 服务端已按 requireManager 鉴权：列表只返回掩码号（如 138****4400），
 * 完整号码必须走 revealLeadPhone 单条解密，且每次都会写入访问审计。
 * 前端不缓存明文、不提供导出。
 */
import { get, post } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export interface LeadSourceItem {
  leadId: string
  /** 掩码号；号码已清除时为空串 */
  phoneMasked: string
  channel: string
  campaignId: string
  status: string
  firstTouch: boolean
  registered: boolean
  firstOrder: boolean
  /** 是否仍留可解密密文（注册后即清除） */
  canReveal: boolean
  consentAt: string
  registeredAt: string
  createdAt: string
}

export interface LeadSourceQuery {
  from: string
  to: string
  channel?: string
}

export interface RevealPhoneResult {
  leadId: string
  phone: string
  maskedPhone: string
  /** 明文可显示秒数（到点自动关闭） */
  visibleSeconds: number
}

export interface RevealPhonePayload {
  /** 必填：回访 / 客诉 / 对账 / other */
  reason: string
  /** reason=other 时必填 */
  reasonNote?: string
}

export async function fetchLeadSources(
  params: LeadSourceQuery & { page: number; pageSize: number }
): Promise<PaginatedResponse<LeadSourceItem>> {
  const res = await get<PaginatedResponse<LeadSourceItem>>('/admin/leads', params)
  return res.data
}

export async function revealLeadPhone(
  leadId: string,
  payload: RevealPhonePayload
): Promise<RevealPhoneResult> {
  const res = await post<RevealPhoneResult>(
    `/admin/leads/${encodeURIComponent(leadId)}/reveal-phone`,
    payload
  )
  return res.data
}
