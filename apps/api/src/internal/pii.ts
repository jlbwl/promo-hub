import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * 回访用手机号密文（AES-256-GCM）。
 *
 * 形态：`v1:base64(iv[12] || ciphertext || tag[16])`
 * AAD：`leadId|channel|campaignId` —— 绑定记录身份，防止密文被跨记录搬运后仍可解密。
 *
 * 密钥只在 promo 侧（LEAD_PII_KEY_V1，32 字节 base64）。growth 永远拿不到密文，
 * 它只拿到 phoneHash + phoneTail。
 */

const PII_KEY_PREFIX = 'v1:'
const IV_LENGTH = 12
const TAG_LENGTH = 16

function decodePiiKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64')
  if (key.length !== 32) {
    throw new Error(`LEAD_PII_KEY_V1 长度非法：期望 32 字节，实际 ${key.length}`)
  }
  return key
}

export function piiKeyConfigured(raw = process.env.LEAD_PII_KEY_V1 || ''): boolean {
  try {
    decodePiiKey(raw)
    return true
  } catch {
    return false
  }
}

export function aadOf(leadId: string, channel: string, campaignId: string): Buffer {
  return Buffer.from(`${leadId}|${channel}|${campaignId}`, 'utf8')
}

export function encryptPhone(
  phone: string,
  leadId: string,
  channel: string,
  campaignId: string,
  keyBase64?: string
): string {
  const key = decodePiiKey(keyBase64 ?? process.env.LEAD_PII_KEY_V1 ?? '')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aadOf(leadId, channel, campaignId))
  const ciphertext = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return PII_KEY_PREFIX + Buffer.concat([iv, ciphertext, tag]).toString('base64')
}

/**
 * 回访用密文解密（管理端「查看完整号码」与列表掩码共用）。
 *
 * 只在 promo 服务端调用，明文不得出网、不得落日志、不得写缓存。
 * 任何失败（密钥缺失/长度非法、版本前缀不符、AAD 不匹配、密文被篡改、base64 损坏）
 * 一律返回 null，由调用方转成业务提示：**不抛异常**，否则驱动层异常会带出密文片段。
 */
export function decryptPhone(
  encrypted: string,
  leadId: string,
  channel: string,
  campaignId: string,
  keyBase64?: string
): string | null {
  const raw = String(encrypted ?? '')
  if (!raw.startsWith(PII_KEY_PREFIX)) return null

  try {
    const key = decodePiiKey(keyBase64 ?? process.env.LEAD_PII_KEY_V1 ?? '')
    const payload = Buffer.from(raw.slice(PII_KEY_PREFIX.length), 'base64')
    // 至少要有 iv[12] + 密文(非空) + tag[16]
    if (payload.length <= IV_LENGTH + TAG_LENGTH) return null

    const iv = payload.subarray(0, IV_LENGTH)
    const tag = payload.subarray(payload.length - TAG_LENGTH)
    const ciphertext = payload.subarray(IV_LENGTH, payload.length - TAG_LENGTH)

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(aadOf(leadId, channel, campaignId))
    decipher.setAuthTag(tag)
    const phone = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    return phone || null
  } catch {
    return null
  }
}
