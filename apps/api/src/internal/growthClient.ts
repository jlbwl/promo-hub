import { randomUUID } from 'node:crypto'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { env } from '../config/env.js'
import { buildCanonicalString, canonicalQuery, signCanonical } from './auth/hmac.js'
import logger from '../utils/logger.js'

/**
 * promo → growth 内部接口的通用调用器（HMAC-SHA256）。
 *
 * 设计口径与《AI获客系统内部接口契约说明》一致：
 * - 头与签名串：`X-Jlb-*`、METHOD\nPATH\nQUERY\nTIMESTAMP\nNONCE\nSHA256(body)；
 * - 密钥**不与 INTERNAL_KEYS 混用**：promo 侧用 GROWTH_INTERNAL_KEYS，growth 侧用
 *   同一份密钥校验，单向泄露不影响另一个方向；
 * - 只走本机回环 http://127.0.0.1:3100，不经 Nginx（公网路径必须 404）。
 */

export interface GrowthEnvelope<T> {
  code: number
  message: string
  data: T
}

const ALLOWED_METHODS = new Set(['GET', 'PUT', 'POST'])

function pickKey(): { keyId: string; secret: string } {
  const { keyId, keys } = env.growth
  const chosen = keyId || Object.keys(keys)[0] || ''
  const secret = chosen ? keys[chosen] : ''
  if (!chosen || !secret) {
    throw new AppError('获客系统内部接口未配置（GROWTH_INTERNAL_KEYS）', 6005, HttpStatus.FORBIDDEN)
  }
  return { keyId: chosen, secret }
}

function buildQuery(params?: Record<string, string | number>): string {
  if (!params) return ''
  const pairs = Object.entries(params)
    .map(([key, value]) => [key, String(value)] as [string, string])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return new URLSearchParams(pairs).toString()
}

export async function callGrowth<T>(
  method: string,
  path: string,
  options: { query?: Record<string, string | number>; body?: unknown } = {}
): Promise<T> {
  if (!ALLOWED_METHODS.has(method)) throw new Error(`不支持的请求方法：${method}`)

  const { keyId, secret } = pickKey()
  const query = buildQuery(options.query)
  const bodyText = options.body === undefined ? '' : JSON.stringify(options.body)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonce = randomUUID().replace(/-/g, '')
  const canonical = buildCanonicalString({
    method,
    path,
    query: canonicalQuery(query),
    timestamp,
    nonce,
    body: bodyText,
  })
  const url = `${env.growth.baseUrl}${path}${query ? `?${query}` : ''}`

  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        'X-Jlb-Key-Id': keyId,
        'X-Jlb-Timestamp': timestamp,
        'X-Jlb-Nonce': nonce,
        'X-Jlb-Signature': signCanonical(secret, canonical),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: bodyText || undefined,
      signal: AbortSignal.timeout(env.growth.timeoutMs),
    })
  } catch (error) {
    logger.warn('[growth] 调用失败', {
      path,
      error: (error as Error)?.name || 'unknown',
    })
    throw new AppError('获客系统暂时不可用', ErrorCode.INTERNAL_SERVER_ERROR, 502)
  }

  let payload: GrowthEnvelope<T> | null = null
  try {
    payload = (await response.json()) as GrowthEnvelope<T>
  } catch {
    payload = null
  }

  if (!response.ok || !payload || payload.code !== 0) {
    const message = payload?.message || `获客系统返回错误（HTTP ${response.status}）`
    const code = payload?.code || ErrorCode.INTERNAL_SERVER_ERROR
    if (response.status === 400 || response.status === 404) {
      throw new AppError(message, code, response.status)
    }
    if (response.status === 401 || response.status === 403) {
      logger.warn('[growth] 鉴权失败', { path, status: response.status, code })
      throw new AppError('获客系统鉴权失败，请联系运维核对 GROWTH_INTERNAL_KEYS', 6504, 503)
    }
    throw new AppError('获客系统暂时不可用', 6504, 503)
  }
  return payload.data
}
