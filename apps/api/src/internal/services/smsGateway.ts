import { getCacheService } from '../../services/cache/index.js'
import { smsRateLimitConfig } from '../../config/security.js'
import { generateSmsCode, sendSmsCode } from '../../utils/sms.js'
import { normalizePhone } from '../phone/normalize.js'
import { hashPhone } from '../phone/hash.js'
import { invalidPhoneError, invalidCodeError, invalidPayloadError, rateLimitedError } from '../errors.js'
import { markLeadsVerified } from './leads.js'
import logger from '../../utils/logger.js'

/**
 * 内部短信验证码代发/校验。
 *
 * 边界（决策 3）：
 * - growth 不持有短信密钥，不生成验证码，不落库；发送与校验全部在 promo 完成；
 * - 存储命名空间与登录验证码完全隔离：`sms:code:int:{scene}:{phoneHash}`，
 *   不会出现"登录码拿来验线索"；
 * - Redis key 用 phoneHash 而不是明文手机号：Redis 的 key 会出现在 MONITOR/慢日志里，
 *   用哈希避免明文外溢；
 * - 频控复用现有口径（同号 1/分、5/天；同来源 20/天），计数在 promo 侧；
 *   来源 IP 由 growth 传入"渠道用户"维度（kf/站内各自一个桶），不能用回环地址，
 *   否则所有调用共用 127.0.0.1 的 20/天额度；
 * - 验证码通过**不构成同意**（同意只来自留资页勾选）；只有 lead_* 场景会提升线索
 *   verified，identity_verify 只返回该号码是否已注册及其 userId。
 */

const CODE_TTL_SECONDS = 300
const RESEND_AFTER_SECONDS = 60
const REQUEST_ID_TTL_SECONDS = 60
// identity_verify：AI 客服里"先验证手机号，再查本人佣金/结算"的场景。
// 与 lead_* 共用同一套发送/校验与频控，但 Redis 命名空间按 scene 隔离。
const SCENES = new Set(['lead_verify', 'lead_callback', 'identity_verify'])

export interface SmsSendResult {
  expiresIn: number
  resendAfterSeconds: number
}

export interface SmsVerifyResult {
  verified: boolean
  phoneHash: string
  /** 该号码在 promo 是否已注册；未注册时 userId 为 null，growth 不建立绑定 */
  registered: boolean
  userId: string | null
}

interface SmsSendInput {
  phone?: unknown
  scene?: unknown
  requestId?: unknown
  sourceIp?: unknown
}

const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function requireScene(raw: unknown): string {
  const scene = asString(raw)
  if (!SCENES.has(scene)) throw invalidPayloadError('scene 非法')
  return scene
}

const codeKey = (scene: string, phoneHash: string): string => `sms:code:int:${scene}:${phoneHash}`

async function consumeQuota(scene: string, phoneHash: string, ip: string): Promise<void> {
  const cache = getCacheService()
  const targets = [
    { key: `sms:rl:int:phone:1m:${phoneHash}`, ttl: 60, limit: smsRateLimitConfig.phonePerMinute },
    { key: `sms:rl:int:phone:1d:${phoneHash}`, ttl: 86400, limit: smsRateLimitConfig.phonePerDay },
    ...(ip
      ? [{ key: `sms:rl:int:ip:1d:${ip}`, ttl: 86400, limit: smsRateLimitConfig.ipPerDay }]
      : []),
  ]
  for (const target of targets) {
    const state = await cache.incrementCounter(target.key, target.ttl)
    if (state.count > target.limit) {
      throw rateLimitedError()
    }
  }
  void scene
}

export async function sendInternalSmsCode(input: SmsSendInput): Promise<SmsSendResult> {
  const normalized = normalizePhone(input.phone)
  if (!normalized.ok) throw invalidPhoneError(`手机号不可用（${normalized.reason}）`)
  const scene = requireScene(input.scene)

  const requestId = asString(input.requestId).slice(0, 64)
  if (!requestId) throw invalidPayloadError('requestId 必填')

  const phoneHash = hashPhone(normalized.value)
  const cache = getCacheService()

  // 幂等：同 requestId 60s 内重复提交直接返回上次结果，不重复计费
  const idemKey = `sms:int:req:${requestId}`
  const cached = await cache.get<SmsSendResult>(idemKey)
  if (cached) return cached

  const ip = asString(input.sourceIp).slice(0, 64)
  await consumeQuota(scene, phoneHash, ip)

  const code = generateSmsCode()
  await cache.set(codeKey(scene, phoneHash), { code, createdAt: Date.now() }, CODE_TTL_SECONDS)

  // 42 分钟窗口内同一号码同场景只保留最新码；发送失败则回滚 Redis，避免"码存了但没发出去"
  const sent = await sendSmsCode(normalized.value, code)
  if (!sent.success) {
    await cache.delete(codeKey(scene, phoneHash))
    logger.warn('[internal] 短信发送失败', { scene, phoneHashTail: phoneHash.slice(-8) })
    throw invalidCodeError(sent.message || '短信发送失败')
  }

  const result: SmsSendResult = { expiresIn: CODE_TTL_SECONDS, resendAfterSeconds: RESEND_AFTER_SECONDS }
  await cache.set(idemKey, result, REQUEST_ID_TTL_SECONDS)
  return result
}

export async function verifyInternalSmsCode(input: {
  phone?: unknown
  code?: unknown
  scene?: unknown
}): Promise<SmsVerifyResult> {
  const normalized = normalizePhone(input.phone)
  if (!normalized.ok) throw invalidPhoneError(`手机号不可用（${normalized.reason}）`)
  const scene = requireScene(input.scene)
  const code = asString(input.code)
  if (!/^\d{4,8}$/.test(code)) throw invalidPayloadError('验证码格式非法')

  const phoneHash = hashPhone(normalized.value)
  const cache = getCacheService()
  const stored = await cache.get<{ code: string }>(codeKey(scene, phoneHash))
  if (!stored || stored.code !== code) {
    // 失败次数不计入（避免侧信道），统一返回 2005
    throw invalidCodeError()
  }

  // 一次性：校验通过即删除
  await cache.delete(codeKey(scene, phoneHash))
  // 只有留资场景才回写线索"已验证"；身份验证不应改 lead_source 的状态
  if (scene.startsWith('lead_')) {
    await markLeadsVerified(phoneHash)
  }

  const { queryOne } = await import('../../db.js')
  const user = await queryOne<{ id: string }>('SELECT id FROM users WHERE phoneHash = ? LIMIT 1', [phoneHash])

  return {
    verified: true,
    phoneHash,
    registered: Boolean(user),
    // 只回 userId（不回声明的手机号/昵称）；growth 侧仅存这个值与验证结果
    userId: user?.id ?? null,
  }
}
