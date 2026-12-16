import { maskPhone } from './phone.js'

/**
 * 日志元数据脱敏。
 *
 * 背景：internal 链路会把手机号、HMAC 签名、nonce、密文等带进日志上下文，
 * 一旦进采集系统就再也收不回来（不可逆）。因此脱敏必须发生在**写日志之前**，
 * 由 logger 统一兜底，而不是靠调用方自觉。
 *
 * 覆盖 9 类：
 * 1 手机号  2 回访密文（v1:）  3 64 位哈希  4 签名头  5 nonce
 * 6 验证码  7 rawBody/body     8 token/password/secret  9 IP
 */

const SENSITIVE_EXACT = /^(code|smscode|sms_code|verifycode|verify_code|verificationcode|captcha|nonce|signature|rawbody|raw_body|body)$/i
const SENSITIVE_CONTAINS = /(password|passwd|pwd|secret|token|authorization|cookie|api_?key)/i
const SHA256_HEX = /\b[a-f0-9]{64}\b/gi
const PII_CIPHER = /v1:[A-Za-z0-9+/=]{8,}/g
const CN_MOBILE = /\b1[3-9]\d{9}\b/g
const SIGNATURE_HEX = /\b[a-f0-9]{40,128}\b/gi
const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g

const MAX_DEPTH = 6

const redactString = (value: string): string => {
  if (value.length > 512) return `<redacted ${value.length} chars>`
  return value
    // 密文先处理，避免其中的 base64 被后面的规则二次切割
    .replace(PII_CIPHER, 'v1:***')
    .replace(CN_MOBILE, (m) => maskPhone(m))
    .replace(SHA256_HEX, (m) => `${m.slice(0, 8)}…`)
    .replace(SIGNATURE_HEX, (m) => `${m.slice(0, 8)}…`)
}

const redactIp = (value: string): string => value.replace(IPV4, (_m, a, b, c) => `${a}.${b}.${c}.***`)

function walk(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return '<depth-limit>'
  if (value === null || value === undefined) return value
  if (Buffer.isBuffer(value)) return `<buffer ${value.length} bytes>`
  if (typeof value === 'string') return redactString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactEntry(key, val, depth + 1)
    }
    return out
  }
  return '<unsupported>'
}

function redactEntry(key: string, value: unknown, depth = 0): unknown {
  // Buffer 只留长度：既不含内容，又保留"确实有 body"的排查线索
  if (Buffer.isBuffer(value)) return `<buffer ${value.length} bytes>`

  if (SENSITIVE_EXACT.test(key)) {
    const lower = key.toLowerCase()
    if (lower === 'nonce' || lower === 'signature') {
      return typeof value === 'string' ? `${value.slice(0, 6)}…` : '***'
    }
    return '***'
  }
  if (SENSITIVE_CONTAINS.test(key)) return '***'
  if (key.toLowerCase() === 'ip' && typeof value === 'string') return redactIp(value)
  if (key.toLowerCase() === 'phone' && typeof value === 'string') return maskPhone(value)
  if (key.toLowerCase().includes('phonehash') && typeof value === 'string') {
    return `${value.slice(0, 8)}…`
  }
  return walk(value, depth)
}

/** 对外唯一入口：对象/数组/字符串都能安全传入 */
export function redactMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta) return meta
  return walk(meta, 0) as Record<string, unknown>
}

export { redactString, redactIp }
