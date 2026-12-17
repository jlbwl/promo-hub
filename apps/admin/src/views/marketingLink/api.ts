/**
 * AI 获客推广链接（管理端，仅 admin）。
 *
 * 签名全部由服务端完成：前端只拿到完整链接与到期信息，任何请求/响应都不含签名密钥。
 */
import { get, getBlob, post } from '@promo/shared/utils/request'

export type LeadLinkExpiryStatus = 'never' | 'active' | 'expiring' | 'expired'

export interface MarketingLinkItem {
  id: string
  channel: string
  channelLabel: string
  campaignId: string
  /** 落地页路径段（growth 路由为 /p/{campaign_id}） */
  slug: string
  /** 完整签名链接，可直接投放 / 生成二维码 */
  link: string
  /** Unix 秒，0 = 长期有效 */
  exp: number
  /** 北京时间到期时间；长期有效为空串 */
  expiresAt: string
  status: LeadLinkExpiryStatus
  /** 剩余天数；长期有效为 null，已过期为 0 */
  daysLeft: number | null
  createdBy: string
  createdAt: string
}

export interface CreateMarketingLinkPayload {
  channel: string
  campaignId: string
  /** 0 = 长期有效 */
  validDays: number
}

/** 可签发渠道与 growth 落地页白名单一致（其它值会被落地页折叠成 other） */
export const LEAD_LINK_CHANNELS: Array<{ value: string; label: string }> = [
  { value: 'douyin', label: '抖音' },
  { value: 'xiaohongshu', label: '小红书' },
  { value: 'tieba', label: '贴吧' },
  { value: 'wecom', label: '微信' },
  { value: 'referral', label: '转介绍' },
  { value: 'other', label: '其他' },
]

export const LEAD_LINK_VALID_DAYS: Array<{ value: number; label: string }> = [
  { value: 0, label: '长期有效' },
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 180, label: '180 天' },
  { value: 365, label: '365 天' },
]

export async function fetchMarketingLinks(): Promise<{
  list: MarketingLinkItem[]
  total: number
}> {
  const res = await get<{ list: MarketingLinkItem[]; total: number }>('/admin/marketing-links')
  return res.data
}

export async function createMarketingLink(
  payload: CreateMarketingLinkPayload
): Promise<MarketingLinkItem> {
  const res = await post<MarketingLinkItem>('/admin/marketing-links', payload)
  return res.data
}

export async function exportMarketingLinksCsv(): Promise<Blob> {
  return getBlob('/admin/marketing-links/export')
}
