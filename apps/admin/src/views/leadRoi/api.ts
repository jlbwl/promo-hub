/**
 * AI 获客渠道 ROI 只读接口（管理端）
 *
 * 服务端已按 requireManager 鉴权，并且只返回渠道计数、手机号后四位与脱敏 leadId；
 * 前端不组装任何敏感字段，也不提供导出。
 */
import { get } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export interface LeadRoiBucket {
  channel: string
  campaignId?: string
  leads: number
  firstTouchLeads: number
  registered: number
  conversionRate: number
  revoked: number
}

export interface LeadRoiDailyPoint {
  date: string
  leads: number
  firstTouchLeads: number
  registered: number
  revoked: number
}

export interface LeadRoiTotals {
  leads: number
  firstTouchLeads: number
  registered: number
  conversionRate: number
  revoked: number
}

export interface LeadRoiSummary {
  range: { from: string; to: string; days: number }
  filters: { channel: string; campaignId: string }
  totals: LeadRoiTotals
  byChannel: LeadRoiBucket[]
  byCampaign: LeadRoiBucket[]
  dailyTrend: LeadRoiDailyPoint[]
  generatedAt: string
}

export interface LeadRoiLead {
  leadId: string
  phoneTail: string
  channel: string
  campaignId: string
  status: string
  firstTouch: boolean
  registered: boolean
  createdAt: string
}

export interface LeadRoiQuery {
  from: string
  to: string
  channel?: string
  campaignId?: string
}

export async function fetchLeadRoiSummary(params: LeadRoiQuery): Promise<LeadRoiSummary> {
  const res = await get<LeadRoiSummary>('/admin/lead-roi/summary', params)
  return res.data
}

export async function fetchLeadRoiLeads(
  params: LeadRoiQuery & { page: number; pageSize: number }
): Promise<PaginatedResponse<LeadRoiLead>> {
  const res = await get<PaginatedResponse<LeadRoiLead>>('/admin/lead-roi/leads', params)
  return res.data
}
