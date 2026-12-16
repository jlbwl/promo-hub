import type { Request, RequestHandler } from 'express'
import logger from '../../utils/logger.js'

/**
 * /internal 前缀的"仅回环直连"守卫。
 *
 * 为什么不能只判 remoteAddress：Nginx 反代时上游看到的 remoteAddress 同样是 127.0.0.1，
 * 于是公网 `https://域名/api/internal/...`（Nginx 剥掉 /api 前缀）会一路打进来。
 * 因此必须「回环来源」**且**「不带任何反代头」两个条件同时成立才放行。
 *
 * 拒绝时返回 404 而不是 401/403：不泄露该路径存在，避免被当作可探测的鉴权面。
 * 本中间件必须挂在 body 解析与 HMAC 之前，尽量早失败。
 */

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** 只要出现任一反代头，就认定"不是直连" */
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'x-forwarded-proto', 'forwarded'] as const

export type DirectCheck =
  | { ok: true }
  | { ok: false; reason: 'non-loopback' | 'proxy-header' }

/** 纯判据，便于单测直接调用（不依赖真实 TCP 对端） */
export function checkDirectRequest(req: Pick<Request, 'socket' | 'headers'>): DirectCheck {
  const remote = req.socket?.remoteAddress ?? ''
  const hasProxyHeader = PROXY_HEADERS.some((name) => req.headers[name] !== undefined)
  if (hasProxyHeader) return { ok: false, reason: 'proxy-header' }
  if (!LOOPBACK_ADDRESSES.has(remote)) return { ok: false, reason: 'non-loopback' }
  return { ok: true }
}

export const loopbackOnly: RequestHandler = (req, res, next) => {
  const result = checkDirectRequest(req)
  if (result.ok) {
    next()
    return
  }
  // 只记路径与拒绝原因，绝不记录反代头的原值（可能含客户端 IP）
  logger.debug('[internal] 拒绝非直连请求', { path: req.path, reason: result.reason })
  res.status(404).json({ code: 404, message: 'Not Found', data: null, timestamp: Date.now() })
}
