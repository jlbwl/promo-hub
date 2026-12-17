import type { Request, Response } from 'express'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { env } from '../config/env.js'
import {
  findMarketingLinkById,
  insertMarketingLink,
  listMarketingLinks,
  marketingLinkExists,
  type MarketingLinkRow,
} from '../data/marketingLink.js'
import {
  buildLeadLink,
  resolveLeadLinkExpiry,
  type LeadLinkExpiryStatus,
} from '../services/leadLinkSigner.js'
import { formatBeijingDateTime, beijingCompactStamp } from '../utils/timezone.js'
import { toCsvLine, UTF8_BOM } from '../utils/csv.js'
import { sendSuccess } from '../utils/response.js'

/**
 * AI 获客推广链接（管理端，仅 admin）。
 *
 * 只提供「查询 + 签发」两种能力：
 * - 签名一律服务端现算，响应里只有链接与到期信息，**不包含密钥**；
 * - 不写 growth 的 campaign 表、不改落地页路由、不碰订单/资金；
 * - 链接失效只影响渠道归因（growth 三态开关照旧），不会让线索丢失。
 */

/**
 * 可签发渠道与 growth 落地页白名单保持一致（`app/api/leads.py` 的 CHANNELS）。
 * 不在这里放开更多枚举：落地页不认识的渠道会被折叠成 `other`，等于白投放。
 */
export const LEAD_LINK_CHANNELS = ['douyin', 'xiaohongshu', 'tieba', 'wecom', 'referral', 'other'] as const

const CHANNEL_LABELS: Record<string, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  tieba: '贴吧',
  wecom: '微信',
  referral: '转介绍',
  other: '其他',
}

/** 与 growth 契约一致的活动编号规则 */
const CAMPAIGN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,31}$/
const MAX_VALID_DAYS = 3650
const DAY_SECONDS = 24 * 60 * 60

const STATUS_LABELS: Record<LeadLinkExpiryStatus, string> = {
  never: '长期有效',
  active: '有效',
  expiring: '即将过期',
  expired: '已过期',
}

export interface MarketingLinkItem {
  id: string
  channel: string
  channelLabel: string
  campaignId: string
  /** 落地页路径段，与 campaignId 相同（growth 路由为 /p/{campaign_id}） */
  slug: string
  /** 完整签名链接（可直接投放/扫码） */
  link: string
  /** Unix 秒，0 = 长期有效 */
  exp: number
  /** 北京时间到期时间；长期有效为空串 */
  expiresAt: string
  status: LeadLinkExpiryStatus
  /** 剩余天数（向上取整）；长期有效为 null，已过期为 0 */
  daysLeft: number | null
  createdBy: string
  createdAt: string
}

/** 未配置签名密钥时明确告知运营，而不是生成一条必然验签失败的链接 */
function requireSigningKey(): string {
  if (!env.leadLink.signingKey) {
    throw new AppError(
      '签名密钥未配置，暂不能签发推广链接（请联系管理员配置 LEAD_PARAM_SIGNING_KEY）',
      6005,
      HttpStatus.FORBIDDEN
    )
  }
  return env.leadLink.signingKey
}

/** mysql2 的 DATETIME 会返回 Date；字符串口径按北京时间墙钟原样取前 19 位 */
function toBeijingText(value: string | Date): string {
  if (value instanceof Date) return formatBeijingDateTime(value)
  const text = String(value || '')
  return text ? text.slice(0, 19).replace('T', ' ') : ''
}

function toItem(row: MarketingLinkRow): MarketingLinkItem {
  const exp = Number(row.exp) || 0
  const expiry = resolveLeadLinkExpiry(exp, Date.now(), env.leadLink.expiringDays)

  return {
    id: row.id,
    channel: row.channel,
    channelLabel: CHANNEL_LABELS[row.channel] || row.channel,
    campaignId: row.campaignId,
    slug: row.campaignId,
    link: buildLeadLink({
      baseUrl: env.leadLink.baseUrl,
      campaignId: row.campaignId,
      channel: row.channel,
      exp,
      key: requireSigningKey(),
    }),
    exp,
    expiresAt: exp > 0 ? formatBeijingDateTime(new Date(exp * 1000)) : '',
    status: expiry.status,
    daysLeft: expiry.daysLeft,
    createdBy: row.createdBy,
    createdAt: toBeijingText(row.createdAt),
  }
}

function badRequest(message: string): AppError {
  return new AppError(message, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

function readChannel(value: unknown): string {
  const channel = String(value ?? '').trim().toLowerCase()
  if (!(LEAD_LINK_CHANNELS as readonly string[]).includes(channel)) {
    throw badRequest(`渠道不合法，可选值：${LEAD_LINK_CHANNELS.join(' / ')}`)
  }
  return channel
}

function readCampaignId(value: unknown): string {
  const campaignId = String(value ?? '').trim().toLowerCase()
  if (!CAMPAIGN_ID_PATTERN.test(campaignId)) {
    throw badRequest('活动编号需为 3-32 位小写字母/数字/下划线/中划线，且以字母或数字开头')
  }
  return campaignId
}

/** 有效期（天）：0 = 长期有效；未传按长期处理，避免历史链接被强制过期 */
function readValidDays(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_VALID_DAYS) {
    throw badRequest(`有效期需为 0-${MAX_VALID_DAYS} 的整数天（0 表示长期有效）`)
  }
  return parsed
}

/** GET /admin/marketing-links */
export async function listMarketingLinksHandler(_req: Request, res: Response): Promise<void> {
  const rows = await listMarketingLinks()
  sendSuccess(res, { list: rows.map(toItem), total: rows.length }, '获取成功')
}

/** POST /admin/marketing-links —— 服务端现签，密钥不出进程 */
export async function createMarketingLinkHandler(req: Request, res: Response): Promise<void> {
  requireSigningKey()

  const body = (req.body || {}) as Record<string, unknown>
  const channel = readChannel(body.channel)
  const campaignId = readCampaignId(body.campaignId)
  const validDays = readValidDays(body.validDays)
  const exp = validDays > 0 ? Math.floor(Date.now() / 1000) + validDays * DAY_SECONDS : 0

  if (await marketingLinkExists(channel, campaignId, exp)) {
    throw new AppError(
      '该渠道 + 活动 + 有效期的链接已存在，可直接复制使用',
      ErrorCode.CONFLICT,
      HttpStatus.CONFLICT
    )
  }

  const id = `mkl_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  await insertMarketingLink({
    id,
    channel,
    campaignId,
    exp,
    // 只记昵称/内部 id，不写手机号
    createdBy: req.user?.nickname || req.user?.id || 'admin',
  })

  const created = await findMarketingLinkById(id)
  if (!created) throw new Error('推广链接创建后读取失败')
  sendSuccess(res, toItem(created), '已生成签名链接')
}

const CSV_HEADER = [
  '渠道',
  '活动 campaignId',
  '落地页路径',
  '完整签名链接',
  '签名到期时间',
  '状态',
  '创建人',
  '创建时间',
]

function csvStatus(item: MarketingLinkItem): string {
  if (item.status === 'expiring') return `即将过期（剩余 ${item.daysLeft} 天）`
  return STATUS_LABELS[item.status]
}

function buildCsvRow(item: MarketingLinkItem): string[] {
  return [
    `${item.channelLabel}（${item.channel}）`,
    item.campaignId,
    `/growth-api/p/${item.slug}`,
    item.link,
    item.expiresAt || '长期有效',
    csvStatus(item),
    item.createdBy || '-',
    item.createdAt || '-',
  ]
}

/** GET /admin/marketing-links/export —— 全量导出（一次发下去，不用逐条复制） */
export async function exportMarketingLinksHandler(_req: Request, res: Response): Promise<void> {
  requireSigningKey()

  const rows = await listMarketingLinks()
  const items = rows.map(toItem)

  res.status(200)
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="marketing-links-${beijingCompactStamp()}.csv"`
  )
  res.setHeader('Cache-Control', 'no-store')
  res.write(UTF8_BOM)
  res.write(toCsvLine(CSV_HEADER))
  for (const item of items) res.write(toCsvLine(buildCsvRow(item)))
  res.end()
}
