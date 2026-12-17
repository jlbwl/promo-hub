import { query, queryOne } from '../../db.js'
import { getUserOrderStats, readRecentOrdersForUser } from '../../data/index.js'
import type { UserOrderBrief } from '../../data/index.js'
import { aiCommissionQueryRateLimitConfig } from '../../config/security.js'
import { getCacheService } from '../../services/cache/index.js'
import logger from '../../utils/logger.js'
import { invalidPayloadError, notFoundError, rateLimitedError } from '../errors.js'

/**
 * 内部接口：按 promo_user_id 返回该用户的佣金/结算摘要（近期明细 + 汇总）。
 *
 * 边界：
 * - 只接受 HMAC 鉴权后的调用方 keyId；目标 userId 必须由 growth 的"身份绑定"给出，
 *   调用方不能借这个接口按手机号/姓名搜索用户；
 * - 只返回安全字段：单号、商品名、金额、状态、日期；不含手机号、姓名、资金号、备注；
 * - 每次查询写 `ai_commission_audits`（谁 keyId、来源渠道、查了谁、结果、时间、IP），
 *   审计写入失败**不返回数据**（资金数据查询必须留痕）；
 * - 限流：keyId 维度 60/分、目标用户 30/小时（阈值可用环境变量覆盖）。
 */

const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const CHANNEL_PATTERN = /^[a-z_]{1,32}$/

export interface CommissionSummaryInput {
  userId?: unknown
  limit?: unknown
  channel?: unknown
  channelUserId?: unknown
  keyId: string
  ip: string
}

export interface CommissionSummaryStats {
  total: number
  pending: number
  approved: number
  pendingPayment: number
  settled: number
  settledAmount: number
  rejected: number
}

export interface CommissionSummary {
  userId: string
  stats: CommissionSummaryStats
  recent: UserOrderBrief[]
  generatedAt: string
}

const asString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 3
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw invalidPayloadError('limit 必须是 1-5 的整数')
  }
  return value
}

async function consumeQuota(keyId: string, userId: string): Promise<void> {
  const cache = getCacheService()
  const byKey = await cache.incrementCounter(`ai:comm:rl:key:${keyId}`, 60)
  if (byKey.count > aiCommissionQueryRateLimitConfig.perKeyPerMinute) {
    throw rateLimitedError('查询过于频繁')
  }
  const byUser = await cache.incrementCounter(`ai:comm:rl:user:${userId}`, 3600)
  if (byUser.count > aiCommissionQueryRateLimitConfig.perUserPerHour) {
    throw rateLimitedError('查询过于频繁')
  }
}

async function writeAudit(input: {
  keyId: string
  channel: string
  channelUserId: string
  targetUserId: string
  result: 'ok' | 'not_found'
  itemCount: number
  settledAmount: number
  ip: string
}): Promise<void> {
  await query(
    `INSERT INTO ai_commission_audits
      (keyId, channel, channelUserId, targetUserId, action, result, itemCount, settledAmount, ip, createdAt)
     VALUES (?, ?, ?, ?, 'commission_summary', ?, ?, ?, ?, NOW(3))`,
    [
      input.keyId,
      input.channel,
      input.channelUserId,
      input.targetUserId,
      input.result,
      input.itemCount,
      input.settledAmount,
      input.ip,
    ]
  )
}

function normalizeStats(raw: Awaited<ReturnType<typeof getUserOrderStats>>): CommissionSummaryStats {
  return {
    total: Number(raw.total) || 0,
    pending: Number(raw.pending) || 0,
    approved: Number(raw.approved) || 0,
    pendingPayment: Number(raw.pendingPayment) || 0,
    settled: Number(raw.settled) || 0,
    settledAmount: Math.round((Number(raw.settledAmount) || 0) * 100) / 100,
    rejected: Number(raw.rejected) || 0,
  }
}

export async function getCommissionSummary(input: CommissionSummaryInput): Promise<CommissionSummary> {
  const userId = asString(input.userId)
  if (!USER_ID_PATTERN.test(userId)) throw invalidPayloadError('userId 非法')
  const channel = asString(input.channel).slice(0, 32)
  if (channel && !CHANNEL_PATTERN.test(channel)) throw invalidPayloadError('channel 非法')
  const channelUserId = asString(input.channelUserId).slice(0, 128)
  const limit = parseLimit(input.limit)
  const keyId = input.keyId || 'unknown'
  const ip = asString(input.ip).slice(0, 64)

  await consumeQuota(keyId, userId)

  const user = await queryOne<{ id: string }>(
    'SELECT id FROM users WHERE id = ? LIMIT 1',
    [userId]
  )
  if (!user) {
    // 查无此号也要留痕：谁在什么时间试图查哪个 userId
    await writeAudit({
      keyId,
      channel,
      channelUserId,
      targetUserId: userId,
      result: 'not_found',
      itemCount: 0,
      settledAmount: 0,
      ip,
    })
    logger.info('[internal] 佣金查询：用户不存在', { keyId, channel, targetUserId: userId })
    throw notFoundError('用户不存在')
  }

  const stats = normalizeStats(await getUserOrderStats(userId))
  const recent = await readRecentOrdersForUser(userId, limit)

  // 审计失败向上抛：不允许"查了资金数据但没留痕"
  await writeAudit({
    keyId,
    channel,
    channelUserId,
    targetUserId: userId,
    result: 'ok',
    itemCount: recent.length,
    settledAmount: stats.settledAmount,
    ip,
  })

  logger.info('[internal] 佣金查询', {
    keyId,
    channel,
    targetUserId: userId,
    itemCount: recent.length,
  })

  return {
    userId,
    stats,
    recent,
    generatedAt: new Date().toISOString(),
  }
}
