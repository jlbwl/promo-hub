import { Request, Response, NextFunction } from 'express'
import { sendError } from '../utils/response.js'
import { smsRateLimitConfig } from '../config/security.js'
import { getCacheService } from '../services/cache/index.js'
import { resolveSmsSendScene } from '../utils/smsScene.js'

/**
 * 短信验证码发送限流（按手机号 + 按来源）
 *
 * 已有的 `smsLimiter`（express-rate-limit）只按 IP 3/min，换 IP 即可对同一号码
 * 无限发送，也无法约束单日成本。这里补充两个维度：
 * - 同一号码：1 分钟 1 次、每天 5 次（换 IP 也绕不过）
 * - 同一来源 IP：每天 20 次（抑制批量遍历手机号）
 *
 * 2.1：计数改为 Redis 固定窗口（CacheService.incrementCounter，首次自增设置 EXPIRE NX），
 * 多进程 / 滚动发布共享同一份计数；Redis 不可用时自动降级进程内计数。
 */

const MINUTE_SECONDS = 60
const DAY_SECONDS = 24 * 60 * 60

interface Target {
  key: string
  ttlSeconds: number
  limit: number
}

export const smsSendLimiter = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const rawPhone = (req.body as { phone?: unknown } | undefined)?.phone
  const phone = typeof rawPhone === 'string' ? rawPhone.trim() : ''
  // 号码缺失/非字符串交给控制器做格式校验，这里不重复报错
  if (!phone) {
    next()
    return
  }

  // 按场景隔离号码维度配额：登录、改密、收款验证各自独立，避免同号账号互相挤占
  const scene = resolveSmsSendScene(req)
  const ip = req.ip || req.socket?.remoteAddress || 'unknown'

  const targets: Target[] = [
    { key: `sms:rl:phone:1m:${scene}:${phone}`, ttlSeconds: MINUTE_SECONDS, limit: smsRateLimitConfig.phonePerMinute },
    { key: `sms:rl:phone:1d:${scene}:${phone}`, ttlSeconds: DAY_SECONDS, limit: smsRateLimitConfig.phonePerDay },
    { key: `sms:rl:ip:1d:${ip}`, ttlSeconds: DAY_SECONDS, limit: smsRateLimitConfig.ipPerDay },
  ]

  const cache = getCacheService()

  try {
    // 先只读检查，避免被拦截的请求白白消耗其它维度配额
    let blocked: { limit: number; retryAfterMs: number } | null = null
    for (const target of targets) {
      const state = await cache.getCounter(target.key)
      if (state && state.count >= target.limit) {
        blocked = { limit: target.limit, retryAfterMs: Math.max(0, state.resetAt - Date.now()) }
        break
      }
    }

    if (blocked) {
      const retryAfterSeconds = Math.max(1, Math.ceil(blocked.retryAfterMs / 1000))
      res.setHeader('Retry-After', String(retryAfterSeconds))
      res.setHeader('X-RateLimit-Limit', String(blocked.limit))
      sendError(res, '验证码发送过于频繁，请稍后再试', 429)
      return
    }

    // 全部维度都通过后才统一自增
    for (const target of targets) {
      await cache.incrementCounter(target.key, target.ttlSeconds)
    }
    next()
  } catch {
    // 限流存储异常不能阻断正常发码，按降级策略放行（计数仍由控制器与上游限流兜底）
    next()
  }
}
