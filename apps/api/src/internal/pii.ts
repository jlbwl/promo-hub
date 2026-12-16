import { createCipheriv, randomBytes } from 'node:crypto'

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
