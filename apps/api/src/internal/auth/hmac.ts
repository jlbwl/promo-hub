import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Request, RequestHandler } from 'express'
import { getCacheService } from '../../services/cache/index.js'
import logger from '../../utils/logger.js'
import { unauthorizedError, featureDisabledError } from '../errors.js'

/**
 * growth → promo 的服务间鉴权（HMAC-SHA256）。
 *
 * 签名串（换行分隔，固定 6 段）：
 *   METHOD\nPATH\nQUERY\nTIMESTAMP\nNONCE\nSHA256_HEX(BODY)
 * - PATH：不含域名的路径，如 /internal/v1/leads
 * - QUERY：按 key 字典序升序、URL 编码后的原始查询串；无查询串时为空串
 * - BODY：原始字节（GET 为空串），先取 SHA256 再转小写 hex
 *
 * 头：X-Jlb-Key-Id / X-Jlb-Timestamp / X-Jlb-Nonce / X-Jlb-Signature
 * 时间窗 ±300s；nonce 600s 去重走 Redis（多进程共享）。
 *
 * 任何校验失败一律 401 + 固定文案「未授权」，原因只进日志，
 * 避免给探测者区分"时间戳错 / 密钥错 / nonce 重放"的信号。
 */

export const INTERNAL_HEADERS = {
  keyId: 'x-jlb-key-id',
  timestamp: 'x-jlb-timestamp',
  nonce: 'x-jlb-nonce',
  signature: 'x-jlb-signature',
} as const

export const TIMESTAMP_WINDOW_SECONDS = 300
export const NONCE_TTL_SECONDS = 600

export type InternalKeyMap = Record<string, string>

export function parseInternalKeys(raw: string | undefined = process.env.INTERNAL_KEYS): InternalKeyMap {
  if (!raw) return {}
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, '')
  if (!trimmed) return {}
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: InternalKeyMap = {}
    for (const [keyId, secret] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof secret === 'string' && secret.length > 0) out[keyId] = secret
    }
    return out
  } catch {
    return {}
  }
}

export function isInternalApiEnabled(keys: InternalKeyMap = parseInternalKeys()): boolean {
  if (process.env.INTERNAL_API_ENABLED === 'false') return false
  return Object.keys(keys).length > 0
}

/** 原始查询串按 key 字典序升序重排，保证两端拼接一致 */
export function canonicalQuery(rawQuery: string): string {
  if (!rawQuery) return ''
  const params = new URLSearchParams(rawQuery)
  const entries = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const ordered = new URLSearchParams()
  for (const [k, v] of entries) ordered.append(k, v)
  return ordered.toString()
}

export interface CanonicalParts {
  method: string
  path: string
  query: string
  timestamp: string
  nonce: string
  body: Buffer | string
}

export function buildCanonicalString(parts: CanonicalParts): string {
  const bodyBuffer = Buffer.isBuffer(parts.body) ? parts.body : Buffer.from(parts.body ?? '', 'utf8')
  return [
    parts.method.toUpperCase(),
    parts.path,
    parts.query,
    parts.timestamp,
    parts.nonce,
    sha256Hex(bodyBuffer),
  ].join('\n')
}

/** 纯 SHA256（非 HMAC），用于 body 摘要 */
export function sha256Hex(data: Buffer | string): string {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '', 'utf8')
  return createHash('sha256').update(buf).digest('hex')
}

export function signCanonical(secret: string, canonical: string): string {
  return createHmac('sha256', secret).update(canonical).digest('hex')
}

const safeEqualHex = (a: string, b: string): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

export interface VerifyInput extends CanonicalParts {
  keyId: unknown
  signature: unknown
  keys?: InternalKeyMap
  nowSeconds?: number
}

export type VerifyFailure =
  | 'key-disabled'
  | 'timestamp-window'
  | 'signature-invalid'

export type VerifyResult =
  | { ok: true; keyId: string }
  | { ok: false; reason: VerifyFailure }

/** 纯函数版本（不含 nonce 去重），便于单测 */
export function verifySignature(input: VerifyInput): VerifyResult {
  const keys = input.keys ?? parseInternalKeys()
  const keyId = typeof input.keyId === 'string' ? input.keyId.trim() : ''
  const secret = keys[keyId]
  if (!keyId || !secret) return { ok: false, reason: 'key-disabled' }

  const ts = Number(input.timestamp)
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  if (!Number.isFinite(ts) || Math.abs(now - ts) > TIMESTAMP_WINDOW_SECONDS) {
    return { ok: false, reason: 'timestamp-window' }
  }

  const expected = signCanonical(secret, buildCanonicalString(input))
  const provided = typeof input.signature === 'string' ? input.signature.trim().toLowerCase() : ''
  if (!safeEqualHex(expected, provided)) return { ok: false, reason: 'signature-invalid' }
  return { ok: true, keyId }
}

/**
 * 验签中间件。
 *
 * 前提：本中间件挂在 `express.raw()` 之后，`req.body` 是原始 Buffer。
 * 验签通过后**不**在这里解析 JSON —— 由路由层显式 `JSON.parse`，
 * 保证"未授权请求不进入 JSON 解析器"。
 */
export const internalAuth: RequestHandler = async (req, _res, next) => {
  const keys = parseInternalKeys()
  if (!isInternalApiEnabled(keys)) {
    next(featureDisabledError())
    return
  }

  const keyId = req.headers[INTERNAL_HEADERS.keyId]
  const timestamp = req.headers[INTERNAL_HEADERS.timestamp]
  const nonce = req.headers[INTERNAL_HEADERS.nonce]
  const signature = req.headers[INTERNAL_HEADERS.signature]

  if (typeof nonce !== 'string' || nonce.trim().length < 8) {
    logger.warn('[internal] 缺少或过短的 nonce', { path: req.path, ip: req.ip })
    next(unauthorizedError())
    return
  }

  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  const result = verifySignature({
    method: req.method,
    path: req.originalUrl.split('?')[0] || req.path,
    query: canonicalQuery(req.originalUrl.split('?')[1] || ''),
    timestamp: typeof timestamp === 'string' ? timestamp : '',
    nonce,
    body,
    keyId,
    signature,
    keys,
  })

  if (!result.ok) {
    // 只记原因与 keyId 前缀，不记签名/密钥/nonce 全量
    logger.warn('[internal] 验签失败', {
      path: req.path,
      ip: req.ip,
      reason: result.reason,
      keyId: typeof keyId === 'string' ? keyId.slice(0, 16) : '',
    })
    next(unauthorizedError())
    return
  }

  // nonce 去重：SETNX + 600s TTL，多进程共享同一份计数
  try {
    const fresh = await getCacheService().setIfAbsent(
      `internal:nonce:${result.keyId}:${nonce}`,
      1,
      NONCE_TTL_SECONDS
    )
    if (!fresh) {
      logger.warn('[internal] nonce 重放', { path: req.path, keyId: result.keyId })
      next(unauthorizedError())
      return
    }
  } catch (err) {
    // Redis 不可用时不放行（宁拒绝不误放），也不把异常抛成 500
    logger.error('[internal] nonce 校验失败', { error: (err as Error)?.message ?? 'unknown' })
    next(unauthorizedError())
    return
  }

  // 挂到请求上供后续 handler 读取（不扩展全局 Request 类型，避免依赖 express-serve-static-core 的内部路径）
  ;(req as Request & { internalAuth?: { keyId: string } }).internalAuth = { keyId: result.keyId }
  next()
}

/** 供路由层解析 raw body */
export function parseRawJson<T>(req: Request): T {
  const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
  if (buffer.length === 0) return {} as T
  return JSON.parse(buffer.toString('utf8')) as T
}

