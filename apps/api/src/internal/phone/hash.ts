import { createHmac } from 'node:crypto'

/**
 * 手机号哈希：HMAC-SHA256(normalizePhone(phone), key) 的小写 hex。
 *
 * 关键点：
 * - env 里的 INTERNAL_PHONE_HASH_KEY 是 32 字节原始密钥的 **base64 编码**，
 *   计算前必须解码；直接拿 44 字符串当 key 会算出完全不同、且无法自证的哈希。
 * - keyId 是「算法 + 规范化规则 + 密钥」的联合版本：改任一项都必须升版，
 *   否则新旧哈希混在一列里无法区分（也因此回填脚本必须带 keyId 版本条件）。
 */

export const PHONE_HASH_KEY_ID = (process.env.INTERNAL_PHONE_HASH_KEY_ID || '').trim() || 'h1'

export const PHONE_HASH_PATTERN = /^[a-f0-9]{64}$/

export function decodeHashKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64')
  if (key.length !== 32) {
    throw new Error(`INTERNAL_PHONE_HASH_KEY 长度非法：期望 32 字节，实际 ${key.length}`)
  }
  return key
}

/**
 * @param normalized 已通过 normalizePhone 的 11 位号码
 * @param keyBase64 缺省读 env，便于单测注入
 */
export function hashPhone(normalized: string, keyBase64?: string): string {
  const raw = keyBase64 ?? process.env.INTERNAL_PHONE_HASH_KEY ?? ''
  return createHmac('sha256', decodeHashKey(raw)).update(normalized).digest('hex')
}
