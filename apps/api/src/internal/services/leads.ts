import { query, queryOne, withTransaction } from '../../db.js'
import logger from '../../utils/logger.js'
import { normalizePhone, phoneTailOf } from '../phone/normalize.js'
import { hashPhone, PHONE_HASH_KEY_ID } from '../phone/hash.js'
import { encryptPhone, piiKeyConfigured } from '../pii.js'
import {
  invalidPhoneError,
  invalidPayloadError,
  notFoundError,
  InternalErrorCode,
} from '../errors.js'
import { AppError } from '../../utils/response.js'
import { formatMySQLDateTime } from '../../data/utils.js'
import type { RowDataPacket } from 'mysql2'

/**
 * lead_source 读写（promo 侧）。
 *
 * 该表只存"渠道归因 + 合规凭证"，不存会话内容、不存业绩归属。
 * 所有手机号相关写入都必须先过 normalizePhone + hashPhone，禁止在别处自行清洗。
 */

export type MatchStatus = 'unmatched' | 'matched' | 'registered' | 'revoked'
export type LeadStatus = 'unverified' | 'verified' | 'registered' | 'revoked' | 'expired' | 'anonymized'

export interface ConsentInput {
  version?: unknown
  textHash?: unknown
  source?: unknown
  acceptedAt?: unknown
}

export interface LeadUpsertInput {
  leadId?: unknown
  phone?: unknown
  channel?: unknown
  campaignId?: unknown
  consent?: ConsentInput
  occurredAt?: unknown
  phoneVerified?: unknown
  channelTrust?: unknown
  sourceIp?: unknown
  userAgent?: unknown
}

export interface LeadUpsertResult {
  leadId: string
  phoneHash: string | null
  phoneTail: string
  isNewLead: boolean
  matchStatus: MatchStatus
  leadStatus: LeadStatus
  phoneEncStored: boolean
}

interface LeadRow extends RowDataPacket {
  leadId: string
  phoneHash: string | null
  phoneHashKeyId: string
  phoneTail: string
  channel: string
  campaignId: string
  status: LeadStatus
  promoUserId: string | null
  consentRevokedAt: string | null
}

/** 写入后按唯一键回查到的真实行（响应的唯一来源） */
interface PersistedLeadRow extends RowDataPacket {
  leadId: string
  phoneTail: string
  status: LeadStatus
  promoUserId: string | null
  phoneEnc: string | null
}

interface UserHashRow extends RowDataPacket {
  id: string
  acquiredChannel: string
}

const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

const CONSENT_SOURCES = new Set(['h5_form', 'wecom_session', 'manual_import', 'other'])

function assertConsent(raw: ConsentInput | undefined): {
  version: string
  textHash: string
  source: string
  acceptedAt: string
} {
  const version = asString(raw?.version)
  const textHash = asString(raw?.textHash)
  const source = asString(raw?.source)
  const acceptedAt = toMysqlDateTime(raw?.acceptedAt, 'consent.acceptedAt')
  if (!version || !textHash || !source) {
    throw invalidPayloadError('consent 缺少必填字段（version/textHash/source/acceptedAt）')
  }
  if (!CONSENT_SOURCES.has(source)) {
    throw invalidPayloadError('consent.source 非法')
  }
  // 验证码（sms_verify）不是同意来源，这里不接受，避免"用验证动作冒充同意"
  return { version, textHash, source, acceptedAt }
}

/**
 * 任意时间输入 → 落库用的 `YYYY-MM-DD HH:mm:ss`（**东八区墙钟**）。
 *
 * 复用 `data/utils.formatMySQLDateTime` 的既有口径（`OrderService` 的 nowMySQL 也走它），
 * 不另造一套时区换算：库时区是 +08:00，若按 UTC 落库会整体偏 8 小时。
 * 非法/缺失一律 6006（400），不允许冒泡成 500。
 */
export function toMysqlDateTime(value: unknown, field: string): string {
  const raw = asString(value)
  if (!raw) throw invalidPayloadError(`${field} 必填`)
  const formatted = formatMySQLDateTime(raw)
  if (!formatted) throw invalidPayloadError(`${field} 不是合法时间`)
  return formatted
}

async function findUserByHash(phoneHash: string): Promise<UserHashRow | null> {
  return queryOne<UserHashRow>(
    'SELECT id, acquiredChannel FROM users WHERE phoneHash = ? LIMIT 1',
    [phoneHash]
  )
}

/**
 * 线索幂等 upsert。
 *
 * - 同 leadId 重复提交：内容（phoneHash）必须一致，否则 6007；
 * - 新建为 unverified；growth 完成号码校验后二次提交（phoneVerified=true）升 verified；
 * - 该号码在 users 里已注册时，新建即落 registered 并写 promoUserId/registeredAt，
 *   不能让"已注册"的行停在 unverified（与 registered=true 自相矛盾）；
 * - 命中的 users 会把渠道回填到 users.acquiredChannel（仅当为空），
 *   这样老用户也能进入渠道 ROI 统计。
 */
export async function upsertLead(input: LeadUpsertInput): Promise<LeadUpsertResult> {
  const leadId = asString(input.leadId)
  if (!leadId) throw invalidPayloadError('leadId 必填')

  const normalized = normalizePhone(input.phone)
  if (!normalized.ok) {
    throw invalidPhoneError(`手机号不可用（${normalized.reason}）`)
  }

  const channel = asString(input.channel) || 'other'
  const campaignId = asString(input.campaignId)
  const consent = assertConsent(input.consent)
  const occurredAt = toMysqlDateTime(input.occurredAt, 'occurredAt')
  const wantVerified = input.phoneVerified === true

  const phoneHash = hashPhone(normalized.value)
  const phoneTail = phoneTailOf(normalized.value)

  const existing = await queryOne<LeadRow>(
    'SELECT leadId, phoneHash, phoneHashKeyId, phoneTail, channel, campaignId, status, promoUserId, consentRevokedAt FROM lead_source WHERE leadId = ? LIMIT 1',
    [leadId]
  )

  if (existing) {
    if (existing.consentRevokedAt) {
      // 已撤回：不得复活，直接返回现有状态
      return {
        leadId,
        phoneHash: existing.phoneHash,
        phoneTail: existing.phoneTail,
        isNewLead: false,
        matchStatus: 'revoked',
        leadStatus: 'revoked',
        phoneEncStored: false,
      }
    }
    if (existing.phoneHash && existing.phoneHash !== phoneHash) {
      throw new AppError(
        'leadId 已存在且手机号不一致',
        InternalErrorCode.IDEMPOTENCY_CONFLICT,
        409
      )
    }
    const nextStatus: LeadStatus =
      wantVerified && existing.status === 'unverified' ? 'verified' : existing.status
    await query('UPDATE lead_source SET status = ?, lastSeenAt = NOW() WHERE leadId = ?', [
      nextStatus,
      leadId,
    ])
    const user = await findUserByHash(phoneHash)
    return {
      leadId,
      phoneHash,
      phoneTail,
      isNewLead: false,
      matchStatus: user ? 'matched' : 'unmatched',
      leadStatus: nextStatus,
      phoneEncStored: Boolean(existing.phoneHash),
    }
  }

  // 是否首触：同 phoneHash 是否已有别的线索
  const prior = await queryOne<RowDataPacket>('SELECT leadId FROM lead_source WHERE phoneHash = ? LIMIT 1', [
    phoneHash,
  ])
  const isFirstTouch = !prior

  const user = await findUserByHash(phoneHash)
  // 已注册号码不落密文：留资页承诺"注册后不再单独保存"，密文只服务未注册期间的回访；
  // 已注册行的历史密文由清理任务规则 1 每天兜底清空。
  const phoneEnc =
    user || !piiKeyConfigured() ? null : encryptPhone(normalized.value, leadId, channel, campaignId)
  // 已注册号首建就是 registered：状态必须与 promoUserId 说的事实一致，
  // 否则明细里出现 status=unverified 且 registered=true 的自相矛盾（看板按 promoUserId 计数倒是不受影响）。
  const status: LeadStatus = user ? 'registered' : wantVerified ? 'verified' : 'unverified'
  // 保留期起算：180 天后（同样走东八区口径）
  const expireAt = formatMySQLDateTime(new Date(Date.now() + 180 * 24 * 60 * 60 * 1000)) as string

  // 唯一键（phoneHash, channel, campaignId）命中时，ON DUPLICATE KEY UPDATE 不只刷新
  // lastSeenAt，还要把"这次才发现已注册"的事实补到既存行上（同号再次留资也一致）。
  // 赋值顺序有讲究：MySQL 按从左到右求值，registeredAt 先写（读旧 registeredAt 保留首值），
  // 再写 promoUserId，最后 status 才能看到本次刚写入的 promoUserId。
  // 撤回保护：consentRevokedAt 非空或 status='revoked' 的行一律不改写（不得复活撤回）。
  //
  // 入参 leadId **并没有入库**。所以必须在同一事务内按唯一键回查真实行，
  // 用它的 leadId / status / promoUserId 作为响应——否则会回显一个库里不存在的 id，
  // 调用方（growth）拿它去对账、回填 events 时必然找不到记录。
  //
  // 刻意不依赖 insertId / affectedRows：并发下"插入时被别人抢先"的情形里，
  // insertId 指向的是本次尝试的行，而不是最终生效的那一行。
  const persisted = await withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO lead_source
        (leadId, phoneHash, phoneHashKeyId, phoneTail, phoneEnc, channel, campaignId, status, firstTouch,
         promoUserId, consentVersion, consentTextHash, consentSource, consentAt, consentIp, consentUserAgent,
         registeredAt, lastSeenAt, expireAt, createdAt, updatedAt)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(3),NOW(3))
       ON DUPLICATE KEY UPDATE
         registeredAt = IF(consentRevokedAt IS NULL AND status <> 'revoked' AND VALUES(promoUserId) IS NOT NULL,
                           IFNULL(registeredAt, VALUES(registeredAt)), registeredAt),
         promoUserId = IF(consentRevokedAt IS NULL AND status <> 'revoked'
                            AND (promoUserId IS NULL OR promoUserId = ''),
                          VALUES(promoUserId), promoUserId),
         status = IF(consentRevokedAt IS NULL AND status <> 'revoked'
                       AND promoUserId IS NOT NULL AND promoUserId <> '',
                     'registered', status),
         lastSeenAt = NOW()`,
      [
        leadId,
        phoneHash,
        PHONE_HASH_KEY_ID,
        phoneTail,
        phoneEnc,
        channel,
        campaignId,
        status,
        isFirstTouch ? 1 : 0,
        user?.id ?? null,
        consent.version,
        consent.textHash,
        consent.source,
        consent.acceptedAt,
        asString(input.sourceIp).slice(0, 64),
        asString(input.userAgent).slice(0, 512),
        user ? occurredAt : null,
        occurredAt,
        expireAt,
      ]
    )
    const [rows] = await conn.execute<PersistedLeadRow[]>(
      'SELECT leadId, phoneTail, status, promoUserId, phoneEnc FROM lead_source WHERE phoneHash = ? AND channel = ? AND campaignId = ? LIMIT 1',
      [phoneHash, channel, campaignId]
    )
    // 老用户补渠道归因：只在为空时写，避免覆盖首次来源
    if (user && !user.acquiredChannel) {
      await conn.execute('UPDATE users SET acquiredChannel = ?, acquiredCampaignId = ? WHERE id = ? AND acquiredChannel = ?', [
        channel,
        campaignId,
        user.id,
        '',
      ])
    }
    return rows[0]
  })

  if (!persisted) {
    // 刚写完却查不到，说明唯一键与查询条件不一致（库/模型漂移）。宁可 500 也不回显脏数据。
    throw new Error('lead_source 写入后回查失败：唯一键与查询列可能不一致')
  }

  return {
    leadId: persisted.leadId,
    phoneHash,
    phoneTail: persisted.phoneTail || phoneTail,
    // 入参 leadId 与回查行一致 ⇒ 本次确实新建；不一致 ⇒ 命中唯一键，复用了首条
    isNewLead: persisted.leadId === leadId,
    // 归因以库里真实行为准，不用本次入参覆盖（如首次未命中用户、本次命中）
    matchStatus: persisted.promoUserId ? 'matched' : 'unmatched',
    leadStatus: persisted.status,
    phoneEncStored: Boolean(persisted.phoneEnc),
  }
}

export interface IdentityLookupResult {
  matchStatus: MatchStatus
  promoUserId?: string
  maskedPhone?: string
  registeredAt?: string
}

export async function lookupIdentity(phoneHashRaw: unknown): Promise<IdentityLookupResult> {
  const phoneHash = asString(phoneHashRaw).toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(phoneHash)) {
    throw invalidPayloadError('phoneHash 格式非法')
  }

  const revoked = await queryOne<RowDataPacket>(
    'SELECT leadId FROM lead_source WHERE phoneHash = ? AND consentRevokedAt IS NOT NULL LIMIT 1',
    [phoneHash]
  )
  if (revoked) return { matchStatus: 'revoked' }

  const user = await queryOne<RowDataPacket & { id: string; phone: string; createdAt: string }>(
    'SELECT id, phone, createdAt FROM users WHERE phoneHash = ? LIMIT 1',
    [phoneHash]
  )
  if (!user) return { matchStatus: 'unmatched' }

  const lead = await queryOne<RowDataPacket>(
    'SELECT leadId FROM lead_source WHERE phoneHash = ? AND promoUserId IS NOT NULL LIMIT 1',
    [phoneHash]
  )
  return {
    matchStatus: lead ? 'registered' : 'matched',
    promoUserId: user.id,
    // 只回脱敏号，明文永不出网
    maskedPhone: user.phone ? `${user.phone.slice(0, 3)}****${user.phone.slice(-4)}` : '',
    registeredAt: String(user.createdAt ?? ''),
  }
}

export interface ConsentRevokeResult {
  revoked: boolean
  alreadyRevoked: boolean
  affectedLeadIds: string[]
  piiCleared: boolean
  clearedFields: string[]
}

const CLEARED_FIELDS = ['phoneEnc', 'phoneHash', 'phoneTail', 'consentIp', 'consentUserAgent']

/**
 * 撤回同意：一次事务内清空全部 PII 列，并解除 users 的渠道关联。
 * 幂等：重复撤回返回 revoked=false / alreadyRevoked=true。
 */
export async function revokeConsent(input: {
  phoneHash?: unknown
  reason?: unknown
  requestedAt?: unknown
}): Promise<ConsentRevokeResult> {
  const phoneHash = asString(input.phoneHash).toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(phoneHash)) throw invalidPayloadError('phoneHash 格式非法')
  const reason = asString(input.reason).slice(0, 32)

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute<Array<RowDataPacket & { leadId: string; revokedAt: string | null }>>(
      'SELECT leadId, consentRevokedAt AS revokedAt FROM lead_source WHERE phoneHash = ? FOR UPDATE',
      [phoneHash]
    )
    if (rows.length === 0) {
      throw notFoundError('未找到该手机号对应的线索')
    }

    const affected = rows.map((r) => r.leadId)
    const allRevoked = rows.every((r) => Boolean(r.revokedAt))
    if (allRevoked) {
      return { revoked: false, alreadyRevoked: true, affectedLeadIds: affected, piiCleared: true, clearedFields: CLEARED_FIELDS }
    }

    await conn.execute(
      `UPDATE lead_source
          SET consentRevokedAt = NOW(), status = 'revoked', phoneEnc = NULL, phoneHash = NULL,
              phoneTail = '', consentIp = '', consentUserAgent = '', promoUserId = NULL, updatedAt = NOW(3)
        WHERE phoneHash = ? AND consentRevokedAt IS NULL`,
      [phoneHash]
    )
    await conn.execute(
      "UPDATE users SET acquiredChannel = '', acquiredCampaignId = '' WHERE phoneHash = ?",
      [phoneHash]
    )
    // 审计：只记录动作与原因，不记手机号
    await conn.execute(
      `INSERT INTO lead_pii_access_log (leadId, actorId, actorRole, action, reason, reasonNote, ip, userAgent)
       VALUES (?,?,?,?,?,?,?,?)`,
      [affected[0], 'growth-service', 'internal', 'revoke_consent', reason, '', '', '']
    )

    logger.info('[internal] 同意已撤回', { affected: affected.length, reason })
    return { revoked: true, alreadyRevoked: false, affectedLeadIds: affected, piiCleared: true, clearedFields: CLEARED_FIELDS }
  })
}

/** 短信校验通过后把线索升为 verified */
export async function markLeadsVerified(phoneHash: string): Promise<number> {
  const result = await query(
    "UPDATE lead_source SET status = 'verified' WHERE phoneHash = ? AND status = 'unverified'",
    [phoneHash]
  )
  const header = result as { affectedRows?: number }
  return header.affectedRows ?? 0
}

export interface LeadRegisteredBackfill {
  updated: number
  leadIds: string[]
}

/**
 * 用户注册/登录成功后的幂等回写（promo 自己这张表的账）。
 *
 * 口径：
 * - 只补空：`promoUserId` 已有值就整行跳过，`registeredAt` 用 IFNULL 保留首次值；
 * - 同一号码可能有多条线索（不同 channel/campaign），一次全部推进；
 * - 只更新已有行，**不新建 leadId**，与 growth 侧始终是同一个 leadId；
 * - 已撤回的线索不复活（撤回时 promoUserId 已被清空，这里必须显式排除）；
 * - 注册即清 `phoneEnc`（留资页承诺"注册后不再单独保存"），`phoneHash`/`phoneTail`
 *   保留：前者是账号侧去重锚点，随账号生命周期。存量已注册行的残留密文由
 *   清理任务的规则 1 兜底清空（每日一次）。
 */
export async function backfillLeadRegistered(input: {
  phoneHash: string
  promoUserId: string
  registeredAt: string
}): Promise<LeadRegisteredBackfill> {
  const { phoneHash, promoUserId, registeredAt } = input
  if (!phoneHash || !promoUserId) return { updated: 0, leadIds: [] }

  const pending =
    "phoneHash = ? AND (promoUserId IS NULL OR promoUserId = '') AND consentRevokedAt IS NULL AND status <> 'revoked'"
  const rows = (await query(`SELECT leadId FROM lead_source WHERE ${pending}`, [phoneHash])) as Array<{
    leadId: string
  }>
  if (rows.length === 0) return { updated: 0, leadIds: [] }

  const result = await query(
    `UPDATE lead_source
        SET promoUserId = ?, registeredAt = IFNULL(registeredAt, ?),
            status = 'registered', phoneEnc = NULL, lastSeenAt = NOW()
      WHERE ${pending}`,
    [promoUserId, registeredAt, phoneHash]
  )
  const header = result as { affectedRows?: number }
  return {
    updated: header.affectedRows ?? 0,
    leadIds: rows.map((row) => String(row.leadId)),
  }
}

/**
 * 回写的安全外壳：注册/登录是主流程，渠道账本写失败只能告警。
 * 日志只带 userId / leadId / 原因，不出现手机号或哈希明文。
 */
export async function backfillLeadRegisteredSafely(input: {
  phoneHash: string
  promoUserId: string
  registeredAt: string
}): Promise<void> {
  let leadIds: string[] = []
  try {
    const result = await backfillLeadRegistered(input)
    leadIds = result.leadIds
    if (result.updated > 0) {
      logger.info('[lead_source] 注册/登录回写成功', {
        userId: input.promoUserId,
        leadIds: result.leadIds,
        updated: result.updated,
      })
    }
  } catch (error) {
    logger.warn('[lead_source] 注册/登录回写失败（不影响主流程）', {
      userId: input.promoUserId,
      leadIds,
      error: (error as Error)?.message ?? String(error),
    })
  }
}
