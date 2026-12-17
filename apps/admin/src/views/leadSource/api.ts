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

export interface RevokeLeadPayload {
  /** 必填：用户要求删除 / 用户撤回同意 / 误留资 / other */
  reason: string
  /** reason=other 时必填 */
  reasonNote?: string
}

export interface RevokeLeadResult {
  leadId: string
  revoked: boolean
  alreadyRevoked: boolean
  /** 本次实际清空的字段名（不含字段值） */
  clearedFields: string[]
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

/**
 * 撤回/删除：服务端先让获客系统落墓碑并清 PII，再清 promo 侧记录；不可恢复。
 * 明文与哈希都不会出现在响应里，只返回实际清空的字段名。
 */
export async function revokeLead(
  leadId: string,
  payload: RevokeLeadPayload
): Promise<RevokeLeadResult> {
  const res = await post<RevokeLeadResult>(
    `/admin/leads/${encodeURIComponent(leadId)}/revoke`,
    payload
  )
  return res.data
}
