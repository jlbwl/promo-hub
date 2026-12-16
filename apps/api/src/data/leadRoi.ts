import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'

/**
 * AI 获客渠道 ROI 只读聚合（lead_source）。
 *
 * 口径（与 docs/推广/AI获客渠道ROI看板.md 一致）：
 * - 有效留资：consentRevokedAt 为空的行；已撤回单独计数，不计入留资/首触/注册；
 * - 首触留资：有效且 firstTouch = 1；
 * - 已注册：有效且 promoUserId 非空（撤回时 promoUserId 已被清空，这里仍显式限定）；
 * - 注册转化率 = 已注册数 / 有效留资数，由控制器计算，SQL 只出原始计数。
 *
 * 所有聚合都在 SQL 中完成（GROUP BY + SUM CASE），不把明细行拉进内存；
 * 查询只读取 ROI 所需列，phoneHash / phoneEnc / consentIp / consentUserAgent 永不进入结果集。
 */

export interface LeadRoiScope {
  /** 自然日闭区间起（YYYY-MM-DD，北京时间） */
  from: string
  /** 自然日闭区间止（YYYY-MM-DD，北京时间） */
  to: string
  channel?: string
  campaignId?: string
}

export interface LeadRoiBucket {
  channel: string
  campaignId: string
  leads: number
  firstTouchLeads: number
  registered: number
  revoked: number
}

export interface LeadRoiDailyBucket {
  date: string
  channel: string
  leads: number
  firstTouchLeads: number
  registered: number
  revoked: number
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

export interface LeadRoiListParams extends LeadRoiScope {
  page?: number
  pageSize?: number
}

/** 自然日键加减天数（按 UTC 计算，避免进程时区影响日期结果） */
export function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1, day + days))
  return shifted.toISOString().slice(0, 10)
}

/** 把自然日闭区间转成左闭右开的 DATETIME 边界（库内为北京时间墙钟） */
function rangeBounds(scope: LeadRoiScope): { start: string; endExclusive: string } {
  return {
    start: `${scope.from} 00:00:00`,
    endExclusive: `${addDays(scope.to, 1)} 00:00:00`,
  }
}

function buildWhere(
  scope: LeadRoiScope,
  options: { excludeRevoked?: boolean } = {}
): { where: string; values: unknown[] } {
  const { start, endExclusive } = rangeBounds(scope)
  const conditions = ['createdAt >= ?', 'createdAt < ?']
  const values: unknown[] = [start, endExclusive]
  if (options.excludeRevoked) {
    conditions.push('consentRevokedAt IS NULL')
  }
  if (scope.channel) {
    conditions.push('channel = ?')
    values.push(scope.channel)
  }
  if (scope.campaignId) {
    conditions.push('campaignId = ?')
    values.push(scope.campaignId)
  }
  return { where: `WHERE ${conditions.join(' AND ')}`, values }
}

/**
 * 聚合列：留资 / 首触 / 注册一律排除已撤回，撤回单独计数。
 * 不写成 COUNT(*) + 相减：撤回行数需要与有效数同批扫描得出，避免两次查询口径漂移。
 */
const AGGREGATE_COLUMNS = `
  SUM(CASE WHEN consentRevokedAt IS NULL THEN 1 ELSE 0 END) AS leads,
  SUM(CASE WHEN consentRevokedAt IS NULL AND firstTouch = 1 THEN 1 ELSE 0 END) AS firstTouchLeads,
  SUM(CASE WHEN consentRevokedAt IS NULL AND promoUserId IS NOT NULL AND promoUserId <> '' THEN 1 ELSE 0 END) AS registered,
  SUM(CASE WHEN consentRevokedAt IS NOT NULL THEN 1 ELSE 0 END) AS revoked
`

const toCount = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

interface AggregateRow {
  channel?: string | null
  campaignId?: string | null
  date?: string | null
  leads?: unknown
  firstTouchLeads?: unknown
  registered?: unknown
  revoked?: unknown
}

export async function aggregateLeadsByChannel(scope: LeadRoiScope): Promise<LeadRoiBucket[]> {
  const { where, values } = buildWhere(scope)
  const rows = (await query(
    `SELECT channel, ${AGGREGATE_COLUMNS}
       FROM lead_source
       ${where}
      GROUP BY channel
      ORDER BY leads DESC, channel ASC`,
    values
  )) as AggregateRow[]

  return rows.map((row) => ({
    channel: String(row.channel ?? ''),
    campaignId: '',
    leads: toCount(row.leads),
    firstTouchLeads: toCount(row.firstTouchLeads),
    registered: toCount(row.registered),
    revoked: toCount(row.revoked),
  }))
}

export async function aggregateLeadsByCampaign(scope: LeadRoiScope): Promise<LeadRoiBucket[]> {
  const { where, values } = buildWhere(scope)
  const rows = (await query(
    `SELECT channel, campaignId, ${AGGREGATE_COLUMNS}
       FROM lead_source
       ${where}
      GROUP BY channel, campaignId
      ORDER BY leads DESC, channel ASC, campaignId ASC`,
    values
  )) as AggregateRow[]

  return rows.map((row) => ({
    channel: String(row.channel ?? ''),
    campaignId: String(row.campaignId ?? ''),
    leads: toCount(row.leads),
    firstTouchLeads: toCount(row.firstTouchLeads),
    registered: toCount(row.registered),
    revoked: toCount(row.revoked),
  }))
}

/** 按日 × 渠道聚合；缺失日期由控制器补零 */
export async function aggregateLeadsDaily(scope: LeadRoiScope): Promise<LeadRoiDailyBucket[]> {
  const { where, values } = buildWhere(scope)
  const rows = (await query(
    `SELECT DATE_FORMAT(createdAt, '%Y-%m-%d') AS date, channel, ${AGGREGATE_COLUMNS}
       FROM lead_source
       ${where}
      GROUP BY date, channel
      ORDER BY date ASC, channel ASC`,
    values
  )) as AggregateRow[]

  return rows.map((row) => ({
    date: String(row.date ?? ''),
    channel: String(row.channel ?? ''),
    leads: toCount(row.leads),
    firstTouchLeads: toCount(row.firstTouchLeads),
    registered: toCount(row.registered),
    revoked: toCount(row.revoked),
  }))
}

interface LeadRow {
  leadId: string
  phoneTail: string | null
  channel: string | null
  campaignId: string | null
  status: string | null
  firstTouch: number | string | boolean | null
  registered: number | string | null
  createdAt: string | null
}

/**
 * 最近线索（仅有效留资，倒序）。
 *
 * 已撤回行不展示：撤回时手机号尾号与 promoUserId 已被清空，展示出来只剩空值，
 * 且与"不计入有效留资"的统计口径保持一致。
 */
export async function listRecentLeads(
  params: LeadRoiListParams
): Promise<{ list: LeadRoiLead[]; total: number }> {
  const { where, values } = buildWhere(params, { excludeRevoked: true })
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)
  const offset = (page - 1) * pageSize

  const rows = (await query(
    `SELECT leadId, phoneTail, channel, campaignId, status, firstTouch,
            CASE WHEN promoUserId IS NOT NULL AND promoUserId <> '' THEN 1 ELSE 0 END AS registered,
            DATE_FORMAT(createdAt, '%Y-%m-%d %H:%i:%s') AS createdAt
       FROM lead_source
       ${where}
      ORDER BY createdAt DESC, leadId DESC
      LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  )) as LeadRow[]

  const countRow = (await queryOne(`SELECT COUNT(1) AS count FROM lead_source ${where}`, values)) as
    | { count?: unknown }
    | null

  return {
    list: rows.map((row) => ({
      leadId: String(row.leadId ?? ''),
      phoneTail: String(row.phoneTail ?? ''),
      channel: String(row.channel ?? ''),
      campaignId: String(row.campaignId ?? ''),
      status: String(row.status ?? ''),
      firstTouch: toCount(row.firstTouch) === 1,
      registered: toCount(row.registered) === 1,
      createdAt: String(row.createdAt ?? ''),
    })),
    total: toCount(countRow?.count),
  }
}
