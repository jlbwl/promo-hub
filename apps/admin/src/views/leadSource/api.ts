/**
 * AI 获客线索明细（管理端）
 *
 * 服务端已按 requireManager 鉴权：列表只返回掩码号（如 138****4400），
 * 完整号码必须走 revealLeadPhone 单条解密，且每次都会写入访问审计。
 * 前端不缓存明文、不提供导出。
 */
import { get, post, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

/** 跟进状态：0 待跟进 / 1 跟进中 / 2 已转化 / 3 已流失（与 growth 枚举一致） */
export const FOLLOW_STATUS_OPTIONS = [
  { value: 0, label: '待跟进', tagType: 'danger' },
  { value: 1, label: '跟进中', tagType: 'primary' },
  { value: 2, label: '已转化', tagType: 'success' },
  { value: 3, label: '已流失', tagType: 'info' },
] as const

/** 跟进方式：与 growth `lead_follow_logs.follow_type` 口径一致 */
export const FOLLOW_TYPE_OPTIONS = ['电话', '微信', '其他'] as const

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
  /** 跟进状态；null 表示获客系统暂不可用，本次未取到 */
  followStatus: number | null
  /** 最近一次跟进时间（北京时间墙钟）；从未跟进为空串 */
  lastFollowTime: string
  consentAt: string
  registeredAt: string
  createdAt: string
}

export interface LeadSourceQuery {
  from: string
  to: string
  channel?: string
  /** 0–3；不传表示全部 */
  followStatus?: number
}

export interface LeadFollowLog {
  id: string
  leadId: string
  followType: string
  content: string
  nextFollowTime: string
  createdBy: string
  createdAt: string
}

export interface LeadFollowLogsResult {
  leadId: string
  followStatus: number
  lastFollowTime: string
  revoked: boolean
  logs: LeadFollowLog[]
}

export interface AddLeadFollowPayload {
  followType: string
  content: string
  /** YYYY-MM-DD HH:mm:ss；可空 */
  nextFollowTime?: string
}

export interface AddLeadFollowResult {
  leadId: string
  followStatus: number
  lastFollowTime: string
  revoked: boolean
  log: LeadFollowLog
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

/** 历史跟进（growth 按时间倒序返回；响应不含手机号） */
export async function fetchLeadFollowLogs(leadId: string): Promise<LeadFollowLogsResult> {
  const res = await get<LeadFollowLogsResult>(
    `/admin/leads/${encodeURIComponent(leadId)}/follow-logs`
  )
  return res.data
}

/** 提交一条跟进：服务端写入 growth 并更新状态（待跟进 → 跟进中） */
export async function submitLeadFollow(
  leadId: string,
  payload: AddLeadFollowPayload
): Promise<AddLeadFollowResult> {
  const res = await post<AddLeadFollowResult>(
    `/admin/leads/${encodeURIComponent(leadId)}/follow`,
    payload
  )
  return res.data
}

/** 人工修改跟进状态（含标记已转化 / 已流失） */
export async function updateLeadFollowStatus(
  leadId: string,
  followStatus: number
): Promise<{ leadId: string; followStatus: number; lastFollowTime: string }> {
  const res = await put<{ leadId: string; followStatus: number; lastFollowTime: string }>(
    `/admin/leads/${encodeURIComponent(leadId)}/status`,
    { followStatus }
  )
  return res.data
}
