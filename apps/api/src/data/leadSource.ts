import type { RowDataPacket } from 'mysql2'
import { query, queryOne, withTransaction } from '../db.js'
import { notFoundError } from '../internal/errors.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { maskPhone } from '../utils/phone.js'
import { decryptPhone, piiKeyConfigured } from '../internal/pii.js'
import logger from '../utils/logger.js'
import { listLeadFollowIds, listLeadFollowStates } from '../services/growthLeadClient.js'
import { addDays } from './leadRoi.js'

/**
 * AI 获客线索明细（管理端，`lead_source` 读侧 + 单条号码解密）。
 *
 * 与 `data/leadRoi.ts` 的分工：
 * - leadRoi 只做聚合，结果集永不出现 phoneEnc / 明文；
 * - 本模块是唯一需要触碰 `phoneEnc` 的读路径：默认输出掩码号（`138****4400`），
 *   明文只在「查看完整号码」单条解密时由服务层返回一次，且必须由调用方写审计。
 *
 * 掩码来源（按优先级，都不落新列）：
 * 1. 未注册线索：解 `phoneEnc` 后立即掩码，明文不出本函数；
 * 2. 已注册线索：`phoneEnc` 注册即清空，按 phoneHash 关联 `users.phone` 掩码；
 * 3. 兜底：只有后四位 `phoneTail` 时输出 `****4400`，没有任何号码时返回空串（前端显示 —）。
 */

export interface LeadSourceScope {
  /** 自然日闭区间起（YYYY-MM-DD，北京时间） */
  from: string
  /** 自然日闭区间止（YYYY-MM-DD，北京时间） */
  to: string
  channel?: string
}

export interface LeadSourceListParams extends LeadSourceScope {
  page?: number
  pageSize?: number
  /** 0 待跟进 / 1 跟进中 / 2 已转化 / 3 已流失；不传表示全部 */
  followStatus?: number
}

export interface LeadSourceListItem {
  leadId: string
  /** 掩码号，如 138****4400；已撤回/无号码时为空串 */
  phoneMasked: string
  channel: string
  campaignId: string
  status: string
  firstTouch: boolean
  registered: boolean
  /** promo 侧是否已产生首单通过事件（event_outbox: order.first_approved） */
  firstOrder: boolean
  /** 是否仍留有可解密密文（注册成功后 phoneEnc 即清空，此时无法查看完整号码） */
  canReveal: boolean
  /**
   * growth 侧跟进状态：0 待跟进 / 1 跟进中 / 2 已转化 / 3 已流失。
   * null 表示本次未取到（获客系统不可用时降级展示，不影响其余列）。
   */
  followStatus: number | null
  /** 最近一次跟进时间（北京时间墙钟）；从未跟进为空串 */
  lastFollowTime: string
  consentAt: string
  registeredAt: string
  createdAt: string
}

interface LeadSourceRow {
  leadId: string | null
  phoneTail: string | null
  phoneEnc: string | null
  channel: string | null
  campaignId: string | null
  status: string | null
  firstTouch: number | string | boolean | null
  registered: number | string | null
  firstOrder: number | string | null
  consentAt: string | null
  registeredAt: string | null
  createdAt: string | null
  userPhone: string | null
}

const toCount = (value: unknown): number => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 自然日闭区间 → 左闭右开的 DATETIME 边界（库内为北京时间墙钟） */
function rangeBounds(scope: LeadSourceScope): { start: string; endExclusive: string } {
  return {
    start: `${scope.from} 00:00:00`,
    endExclusive: `${addDays(scope.to, 1)} 00:00:00`,
  }
}

/**
 * 列表 WHERE：默认排除已撤回线索。
 * 撤回当次已清空 phoneEnc / phoneHash / phoneTail，展示出来只剩空值，也无法回访；
 * 与 ROI 看板「已撤回不计入有效留资」保持同一口径。
 */
function buildWhere(scope: LeadSourceScope): { where: string; values: unknown[] } {
  const { start, endExclusive } = rangeBounds(scope)
  const conditions = ['ls.createdAt >= ?', 'ls.createdAt < ?', 'ls.consentRevokedAt IS NULL']
  const values: unknown[] = [start, endExclusive]
  if (scope.channel) {
    conditions.push('ls.channel = ?')
    values.push(scope.channel)
  }
  return { where: `WHERE ${conditions.join(' AND ')}`, values }
}

/** 单条掩码：优先解未注册线索的密文，其次用账号手机号，最后只保留后四位 */
function maskedPhoneOf(row: LeadSourceRow): string {
  const leadId = String(row.leadId ?? '')
  const channel = String(row.channel ?? '')
  const campaignId = String(row.campaignId ?? '')

  if (row.phoneEnc) {
    const plain = decryptPhone(row.phoneEnc, leadId, channel, campaignId)
    if (plain) return maskPhone(plain)
  }
  if (row.userPhone) return maskPhone(row.userPhone)

  const tail = String(row.phoneTail ?? '')
  return tail ? `****${tail}` : ''
}

const FIRST_ORDER_EXISTS = `EXISTS (
           SELECT 1 FROM event_outbox eo
            WHERE eo.eventType = 'order.first_approved'
              AND ls.promoUserId IS NOT NULL AND ls.promoUserId <> ''
              AND JSON_UNQUOTE(JSON_EXTRACT(eo.payload, '$.userId')) = ls.promoUserId
         )`

const LIST_COLUMNS = `ls.leadId, ls.phoneTail, ls.phoneEnc, ls.channel, ls.campaignId, ls.status, ls.firstTouch,
            CASE WHEN ls.promoUserId IS NOT NULL AND ls.promoUserId <> '' THEN 1 ELSE 0 END AS registered,
            CASE WHEN ${FIRST_ORDER_EXISTS} THEN 1 ELSE 0 END AS firstOrder,
            DATE_FORMAT(ls.consentAt, '%Y-%m-%d %H:%i:%s') AS consentAt,
            DATE_FORMAT(ls.registeredAt, '%Y-%m-%d %H:%i:%s') AS registeredAt,
            DATE_FORMAT(ls.createdAt, '%Y-%m-%d %H:%i:%s') AS createdAt,
            u.phone AS userPhone`

function toListItem(row: LeadSourceRow): LeadSourceListItem {
  return {
    leadId: String(row.leadId ?? ''),
    phoneMasked: maskedPhoneOf(row),
    channel: String(row.channel ?? ''),
    campaignId: String(row.campaignId ?? ''),
    status: String(row.status ?? ''),
    firstTouch: toCount(row.firstTouch) === 1,
    registered: toCount(row.registered) === 1,
    firstOrder: toCount(row.firstOrder) === 1,
    canReveal: Boolean(row.phoneEnc),
    followStatus: null,
    lastFollowTime: '',
    consentAt: String(row.consentAt ?? ''),
    registeredAt: String(row.registeredAt ?? ''),
    createdAt: String(row.createdAt ?? ''),
  }
}

/**
 * 用 growth 的跟进状态回填当前页列表。
 * 读失败时不阻断列表：followStatus=null、lastFollowTime 为空，前端显示「—」，
 * 但筛选请求（需要精确总数）会直接失败，不会给出错误的分页结果。
 */
async function attachFollowStates(list: LeadSourceListItem[]): Promise<void> {
  if (!list.length) return
  try {
    const { items } = await listLeadFollowStates(list.map((item) => item.leadId))
    const byId = new Map(items.map((item) => [item.leadId, item]))
    for (const row of list) {
      const state = byId.get(row.leadId)
      row.followStatus = state ? state.followStatus : null
      row.lastFollowTime = state?.lastFollowTime || ''
    }
  } catch (error) {
    logger.warn('[lead_source] 跟进状态回填失败，列表降级展示', {
      error: (error as Error)?.message || 'unknown',
      count: list.length,
    })
  }
}

export async function listLeadSources(
  params: LeadSourceListParams
): Promise<{ list: LeadSourceListItem[]; total: number }> {
  if (params.followStatus !== undefined) return listLeadSourcesByFollowStatus(params)

  const { where, values } = buildWhere(params)
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)
  const offset = (page - 1) * pageSize

  const rows = (await query(
    `SELECT ${LIST_COLUMNS}
       FROM lead_source ls
       LEFT JOIN users u ON u.phoneHash = ls.phoneHash
       ${where}
      ORDER BY ls.createdAt DESC, ls.leadId DESC
      LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  )) as LeadSourceRow[]

  const countRow = (await queryOne(`SELECT COUNT(1) AS count FROM lead_source ls ${where}`, values)) as
    | { count?: unknown }
    | null

  const list = rows.map(toListItem)
  await attachFollowStates(list)

  return { list, total: toCount(countRow?.count) }
}

/**
 * 按跟进状态筛选：先由 growth 给出符合状态的 leadId（含总数与分页），
 * 再回 promo 取掩码号等展示字段，保证「总数 / 分页」以跟进状态为准而不是先分页后过滤。
 */
async function listLeadSourcesByFollowStatus(
  params: LeadSourceListParams
): Promise<{ list: LeadSourceListItem[]; total: number }> {
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)

  const matched = await listLeadFollowIds({
    from: params.from,
    to: params.to,
    followStatus: params.followStatus as number,
    channel: params.channel,
    page,
    pageSize,
  })
  if (!matched.items.length) return { list: [], total: matched.total }

  const placeholders = matched.items.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT ${LIST_COLUMNS}
       FROM lead_source ls
       LEFT JOIN users u ON u.phoneHash = ls.phoneHash
      WHERE ls.leadId IN (${placeholders})
        AND ls.consentRevokedAt IS NULL`,
    matched.items.map((item) => item.leadId)
  )) as LeadSourceRow[]

  // 保持 growth 的时间倒序；promo 侧缺失的行（极少见）直接跳过
  const byId = new Map(rows.map((row) => [String(row.leadId ?? ''), row]))
  const list: LeadSourceListItem[] = []
  for (const item of matched.items) {
    const row = byId.get(item.leadId)
    if (!row) continue
    const mapped = toListItem(row)
    mapped.followStatus = item.followStatus
    mapped.lastFollowTime = item.lastFollowTime || ''
    list.push(mapped)
  }
  return { list, total: matched.total }
}

export type RevealFailureReason =
  | 'not_found'
  | 'revoked'
  | 'cipher_unavailable'
  | 'key_unavailable'
  | 'decrypt_failed'

export type RevealLeadPhoneResult =
  | { ok: true; phone: string }
  | { ok: false; reason: RevealFailureReason }

interface RevealRow {
  leadId: string | null
  phoneEnc: string | null
  channel: string | null
  campaignId: string | null
  consentRevokedAt: string | null
}

/**
 * 单条解密（供「查看完整号码」使用）。
 * 不变式：明文只经本函数返回给调用方一次，不写日志、不缓存、不做批量。
 */
export async function revealLeadPhone(leadId: string): Promise<RevealLeadPhoneResult> {
  const row = await queryOne<RevealRow>(
    'SELECT leadId, phoneEnc, channel, campaignId, consentRevokedAt FROM lead_source WHERE leadId = ? LIMIT 1',
    [leadId]
  )
  if (!row) return { ok: false, reason: 'not_found' }
  if (row.consentRevokedAt) return { ok: false, reason: 'revoked' }
  if (!row.phoneEnc) return { ok: false, reason: 'cipher_unavailable' }
  if (!piiKeyConfigured()) return { ok: false, reason: 'key_unavailable' }

  const phone = decryptPhone(
    row.phoneEnc,
    String(row.leadId ?? leadId),
    String(row.channel ?? ''),
    String(row.campaignId ?? '')
  )
  if (!phone) return { ok: false, reason: 'decrypt_failed' }
  return { ok: true, phone }
}

export interface PiiAccessLogInput {
  leadId: string
  actorId: string
  actorRole: string
  /** reveal_phone / delete_lead / revoke_consent */
  action: string
  reason?: string
  reasonNote?: string
  ip?: string
  userAgent?: string
}

/** 写手机号明文访问审计（`lead_pii_access_log`），同时作为解密限流计数依据 */
export async function writePiiAccessLog(input: PiiAccessLogInput): Promise<void> {
  await query(
    `INSERT INTO lead_pii_access_log (leadId, actorId, actorRole, action, reason, reasonNote, ip, userAgent)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      input.leadId,
      input.actorId,
      input.actorRole,
      input.action,
      (input.reason ?? '').slice(0, 32),
      (input.reasonNote ?? '').slice(0, 255),
      (input.ip ?? '').slice(0, 64),
      (input.userAgent ?? '').slice(0, 512),
    ]
  )
}

/** 解密限流口径（与《openapi.internal.v1.yaml》x-pii-policy.decrypt.rateLimit 一致） */
export const PII_REVEAL_LIMITS = {
  perActorHour: 20,
  perActorDay: 100,
  globalDay: 200,
} as const

/** 统计某操作人在给定时间之后成功解密的次数（入参为北京时间墙钟 YYYY-MM-DD HH:mm:ss） */
export async function countActorReveals(actorId: string, since: string): Promise<number> {
  const row = (await queryOne(
    `SELECT COUNT(1) AS count FROM lead_pii_access_log
      WHERE actorId = ? AND action = 'reveal_phone' AND createdAt >= ?`,
    [actorId, since]
  )) as { count?: unknown } | null
  return toCount(row?.count)
}

/** 统计全站解密次数（全站日上限，防止脚本化批量解密） */
export async function countGlobalReveals(since: string): Promise<number> {
  const row = (await queryOne(
    `SELECT COUNT(1) AS count FROM lead_pii_access_log
      WHERE action = 'reveal_phone' AND createdAt >= ?`,
    [since]
  )) as { count?: unknown } | null
  return toCount(row?.count)
}

/** 撤回前读取必要信息：phoneHash 用于同步 growth 与清 users 渠道归因 */
export interface RevokeLeadTarget {
  leadId: string
  phoneHash: string | null
  alreadyRevoked: boolean
}

export async function findLeadForRevoke(leadId: string): Promise<RevokeLeadTarget | null> {
  const row = await queryOne<{
    leadId: string
    phoneHash: string | null
    consentRevokedAt: string | null
  }>(
    'SELECT leadId, phoneHash, consentRevokedAt FROM lead_source WHERE leadId = ? LIMIT 1',
    [leadId]
  )
  if (!row) return null
  return {
    leadId: String(row.leadId),
    phoneHash: row.phoneHash ? String(row.phoneHash) : null,
    alreadyRevoked: Boolean(row.consentRevokedAt),
  }
}

export interface RevokeLeadSourceInput {
  leadId: string
  actorId: string
  actorRole: string
  reason: string
  reasonNote?: string
  ip?: string
  userAgent?: string
}

export interface RevokeLeadSourceResult {
  leadId: string
  revoked: boolean
  alreadyRevoked: boolean
  clearedFields: string[]
}

/** 撤回时清空的 PII 列（与 growth 侧 revocation.PII_FIELDS 对齐） */
const REVOKED_FIELDS = [
  'phoneEnc',
  'phoneHash',
  'phoneTail',
  'consentIp',
  'consentUserAgent',
  'promoUserId',
]

/**
 * 管理端撤回/删除：墓碑 + 清 PII + 审计，同一事务。
 *
 * 与 `internal/services/leads.revokeConsent` 的区别：那条是 growth 发起、按 phoneHash
 * 定位、操作人固定为 growth-service；本函数由 promo 管理端发起，按 leadId 定位并
 * 写入真实操作人。两条路径的清理字段与「不得复活」口径必须保持一致。
 */
export async function revokeLeadSource(
  input: RevokeLeadSourceInput
): Promise<RevokeLeadSourceResult> {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute<
      Array<RowDataPacket & { leadId: string; phoneHash: string | null; revokedAt: string | null }>
    >('SELECT leadId, phoneHash, consentRevokedAt AS revokedAt FROM lead_source WHERE leadId = ? FOR UPDATE', [
      input.leadId,
    ])
    const row = rows[0]
    if (!row) throw notFoundError('线索不存在')

    const alreadyRevoked = Boolean(row.revokedAt)
    if (!alreadyRevoked) {
      await conn.execute(
        `UPDATE lead_source
            SET consentRevokedAt = NOW(), status = 'revoked', phoneEnc = NULL, phoneHash = NULL,
                phoneTail = '', consentIp = '', consentUserAgent = '', promoUserId = NULL,
                updatedAt = NOW(3)
          WHERE leadId = ? AND consentRevokedAt IS NULL`,
        [input.leadId]
      )
      if (row.phoneHash) {
        // 只解除渠道归因，不动 users.phone 等账号数据
        await conn.execute(
          "UPDATE users SET acquiredChannel = '', acquiredCampaignId = '' WHERE phoneHash = ?",
          [row.phoneHash]
        )
      }
    }

    // 审计：幂等命中也要留一条，便于事后核对"谁在什么时候点过撤回"
    await conn.execute(
      `INSERT INTO lead_pii_access_log (leadId, actorId, actorRole, action, reason, reasonNote, ip, userAgent)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        input.leadId,
        input.actorId,
        input.actorRole,
        'revoke_consent',
        (input.reason ?? '').slice(0, 32),
        (input.reasonNote ?? '').slice(0, 255),
        (input.ip ?? '').slice(0, 64),
        (input.userAgent ?? '').slice(0, 512),
      ]
    )

    return {
      leadId: input.leadId,
      revoked: !alreadyRevoked,
      alreadyRevoked,
      clearedFields: alreadyRevoked ? [] : [...REVOKED_FIELDS],
    }
  })
}
