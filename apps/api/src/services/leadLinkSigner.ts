import { createHmac } from 'node:crypto'

/**
 * 留资落地页链接签名（与 growth 侧 `app/core/signing.py` 逐字节对齐）。
 *
 * 签名串：`v1|<campaignId>|<channel>|<exp>`（各段 trim + 小写，exp 可为空串）
 * 签名值：`hex(HMAC-SHA256(LEAD_PARAM_SIGNING_KEY, 签名串))[:32]`
 *
 * 边界：
 * - 密钥只来自服务端 env，任何返回值、日志、错误信息都不带密钥；
 * - 本模块不改 growth 的算法与三态开关，只负责按同一口径复现；
 * - exp 为 Unix 秒，空串表示「长期有效」（与 growth 手工脚本默认行为一致）。
 */

export const LEAD_LINK_SIGN_VERSION = 'v1'
const SIGNATURE_LENGTH = 32

/** 到期状态：长期 / 有效 / 即将过期 / 已过期 */
export type LeadLinkExpiryStatus = 'never' | 'active' | 'expiring' | 'expired'

export interface LeadLinkExpiry {
  status: LeadLinkExpiryStatus
  /** 剩余天数（向上取整）；长期有效为 null，已过期为 0 */
  daysLeft: number | null
}

/** growth 侧 `_norm`：先 trim 再小写，避免大小写/空白算出两个签名 */
export function normalizeLeadLinkPart(value: string): string {
  return (value || '').trim().toLowerCase()
}

export function buildLeadLinkCanonical(campaignId: string, channel: string, exp = ''): string {
  return [
    LEAD_LINK_SIGN_VERSION,
    normalizeLeadLinkPart(campaignId),
    normalizeLeadLinkPart(channel),
    String(exp ?? '').trim(),
  ].join('|')
}

/** 计算 32 位小写 hex 签名；密钥为空时显式失败，绝不返回半成品链接 */
export function signLeadLink(key: string, campaignId: string, channel: string, exp = ''): string {
  if (!key) throw new Error('LEAD_PARAM_SIGNING_KEY 未配置，无法生成签名链接')
  return createHmac('sha256', key)
    .update(buildLeadLinkCanonical(campaignId, channel, exp), 'utf8')
    .digest('hex')
    .slice(0, SIGNATURE_LENGTH)
}

export interface BuildLeadLinkInput {
  /** 站点前缀，如 https://www.jlbtg.cn/growth-api */
  baseUrl: string
  campaignId: string
  channel: string
  /** Unix 秒；0 / 空表示长期有效 */
  exp?: number
  key: string
}

/**
 * 拼完整落地页链接：`/p/{campaignId}?sig=...&exp=...&ch=...`
 * 参数顺序与 growth 手工脚本一致（sig → exp → ch），便于逐字符比对。
 */
export function buildLeadLink(input: BuildLeadLinkInput): string {
  const campaignId = normalizeLeadLinkPart(input.campaignId)
  const channel = normalizeLeadLinkPart(input.channel)
  const exp = input.exp && input.exp > 0 ? String(Math.floor(input.exp)) : ''
  const sig = signLeadLink(input.key, campaignId, channel, exp)

  const params = new URLSearchParams()
  params.set('sig', sig)
  if (exp) params.set('exp', exp)
  params.set('ch', channel)

  return `${input.baseUrl.replace(/\/+$/, '')}/p/${encodeURIComponent(campaignId)}?${params.toString()}`
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 到期状态计算：已过期 / 剩余 N 天（含）内视为即将过期 / 其余有效 */
export function resolveLeadLinkExpiry(
  exp: number | null | undefined,
  now: number = Date.now(),
  expiringDays = 7
): LeadLinkExpiry {
  if (!exp || exp <= 0) return { status: 'never', daysLeft: null }

  const remainingMs = exp * 1000 - now
  if (remainingMs <= 0) return { status: 'expired', daysLeft: 0 }

  const daysLeft = Math.ceil(remainingMs / DAY_MS)
  const threshold = Math.max(1, expiringDays)
  return {
    status: daysLeft <= threshold ? 'expiring' : 'active',
    daysLeft,
  }
}
