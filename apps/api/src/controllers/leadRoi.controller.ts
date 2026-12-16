import type { Request, Response } from 'express'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { sendPagination, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { beijingDateKey } from '../utils/timezone.js'
import {
  addDays,
  aggregateLeadsByCampaign,
  aggregateLeadsByChannel,
  aggregateLeadsDaily,
  listRecentLeads,
  type LeadRoiBucket,
  type LeadRoiDailyBucket,
  type LeadRoiLead,
  type LeadRoiScope,
} from '../data/leadRoi.js'

/**
 * AI 获客渠道 ROI 只读看板（manager / admin 可看）。
 *
 * 隐私边界：这里的响应只允许出现 phoneTail、脱敏 leadId 与渠道计数；
 * phoneHash / phoneEnc / consentIp / consentUserAgent 一律不查询、不返回，也不提供导出。
 */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const DEFAULT_RANGE_DAYS = 30
const MAX_RANGE_DAYS = 366

function badRequest(message: string): AppError {
  return new AppError(message, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

function readText(value: unknown, field: string, maxLength: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw badRequest(`${field} 参数不合法`)
  const text = value.trim()
  if (text.length > maxLength) throw badRequest(`${field} 超长（最多 ${maxLength} 字符）`)
  return text
}

/** 校验 YYYY-MM-DD 且必须是真实日历日（拒绝 2026-02-30） */
function readDate(value: unknown, field: string): string {
  const text = readText(value, field, 10)
  if (!text) return ''
  if (!DATE_PATTERN.test(text)) throw badRequest(`${field} 格式应为 YYYY-MM-DD`)
  const [year, month, day] = text.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  if (!valid) throw badRequest(`${field} 不是合法日期`)
  return text
}

function daysBetween(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  return Math.round((end - start) / 86_400_000) + 1
}

/** 解析时间范围与渠道筛选；默认近 30 天（含今天） */
export function readLeadRoiScope(query: Request['query']): LeadRoiScope {
  const to = readDate(query.to, 'to') || beijingDateKey()
  const from = readDate(query.from, 'from') || addDays(to, -(DEFAULT_RANGE_DAYS - 1))
  if (from > to) throw badRequest('from 不能晚于 to')
  if (daysBetween(from, to) > MAX_RANGE_DAYS) {
    throw badRequest(`时间范围最多 ${MAX_RANGE_DAYS} 天`)
  }
  const channel = readText(query.channel, 'channel', 32)
  const campaignId = readText(query.campaignId, 'campaignId', 64)
  return {
    from,
    to,
    channel: channel || undefined,
    campaignId: campaignId || undefined,
  }
}

/** leadId 脱敏：仅保留首尾 4 位，避免完整 ID 扩散到前端/日志 */
export function maskLeadId(raw: string): string {
  const leadId = String(raw ?? '')
  if (leadId.length <= 8) return '****'
  return `${leadId.slice(0, 4)}****${leadId.slice(-4)}`
}

/** 注册转化率（百分数，保留 2 位；分母为 0 时返回 0） */
function conversionRate(registered: number, leads: number): number {
  if (leads <= 0) return 0
  return Math.round((registered / leads) * 10_000) / 100
}

function withRate<T extends LeadRoiBucket>(bucket: T): T & { conversionRate: number } {
  return { ...bucket, conversionRate: conversionRate(bucket.registered, bucket.leads) }
}

function sumBuckets(buckets: LeadRoiBucket[]): Omit<LeadRoiBucket, 'channel' | 'campaignId'> {
  return buckets.reduce(
    (acc, bucket) => ({
      leads: acc.leads + bucket.leads,
      firstTouchLeads: acc.firstTouchLeads + bucket.firstTouchLeads,
      registered: acc.registered + bucket.registered,
      revoked: acc.revoked + bucket.revoked,
    }),
    { leads: 0, firstTouchLeads: 0, registered: 0, revoked: 0 }
  )
}

/** 按日补零：趋势图/表不能因为某天没有线索就缺行 */
function fillDailyTrend(
  from: string,
  to: string,
  rows: LeadRoiDailyBucket[]
): Array<{
  date: string
  leads: number
  firstTouchLeads: number
  registered: number
  revoked: number
}> {
  const byDate = new Map<string, { leads: number; firstTouchLeads: number; registered: number; revoked: number }>()
  for (const row of rows) {
    const current = byDate.get(row.date) ?? {
      leads: 0,
      firstTouchLeads: 0,
      registered: 0,
      revoked: 0,
    }
    current.leads += row.leads
    current.firstTouchLeads += row.firstTouchLeads
    current.registered += row.registered
    current.revoked += row.revoked
    byDate.set(row.date, current)
  }

  const trend: Array<{
    date: string
    leads: number
    firstTouchLeads: number
    registered: number
    revoked: number
  }> = []
  for (let date = from; date <= to; date = addDays(date, 1)) {
    trend.push({
      date,
      ...(byDate.get(date) ?? { leads: 0, firstTouchLeads: 0, registered: 0, revoked: 0 }),
    })
  }
  return trend
}

/** GET /admin/lead-roi/summary */
export async function getLeadRoiSummary(req: Request, res: Response): Promise<void> {
  const scope = readLeadRoiScope(req.query)
  const [byChannelRows, byCampaignRows, dailyRows] = await Promise.all([
    aggregateLeadsByChannel(scope),
    aggregateLeadsByCampaign(scope),
    aggregateLeadsDaily(scope),
  ])

  const totalsRaw = sumBuckets(byChannelRows)
  const totalRate =
    totalsRaw.leads > 0 ? Math.round((totalsRaw.registered / totalsRaw.leads) * 10_000) / 100 : 0

  sendSuccess(res, {
    range: { from: scope.from, to: scope.to, days: daysBetween(scope.from, scope.to) },
    filters: { channel: scope.channel ?? '', campaignId: scope.campaignId ?? '' },
    totals: { ...totalsRaw, conversionRate: totalRate },
    byChannel: byChannelRows.map(withRate),
    byCampaign: byCampaignRows.map(withRate),
    dailyTrend: fillDailyTrend(scope.from, scope.to, dailyRows),
    generatedAt: new Date().toISOString(),
  })
}

/** GET /admin/lead-roi/leads */
export async function listLeadRoiLeads(req: Request, res: Response): Promise<void> {
  const scope = readLeadRoiScope(req.query)
  const page = parsePage(req.query.page)
  const pageSize = parsePageSize(req.query.pageSize, 20)

  const { list, total } = await listRecentLeads({ ...scope, page, pageSize })

  sendPagination(
    res,
    // 显式挑字段而不是展开行对象：即便数据层将来多查了列，也不会把敏感字段带到响应里
    list.map((lead: LeadRoiLead) => ({
      leadId: maskLeadId(lead.leadId),
      phoneTail: lead.phoneTail,
      channel: lead.channel,
      campaignId: lead.campaignId,
      status: lead.status,
      firstTouch: lead.firstTouch,
      registered: lead.registered,
      createdAt: lead.createdAt,
    })),
    total,
    page,
    pageSize
  )
}
