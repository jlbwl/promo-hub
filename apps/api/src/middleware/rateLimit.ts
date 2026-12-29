import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import type { Options, Store, IncrementResponse, ClientRateLimitInfo } from 'express-rate-limit'
import type { Request } from 'express'
import { getCacheService } from '../services/cache/index.js'

/**
 * 2.1：基于 CacheService 的限流存储。
 * 计数落在 Redis（INCR + 首次设置 TTL 的 Lua 脚本，Redis 2.6+ 兼容），多进程 / 滚动发布共享；
 * Redis 不可用时自动降级为进程内计数，与 CacheService 其它能力一致。
 */
class RedisRateLimitStore implements Store {
  readonly localKeys = false
  readonly prefix = 'rl:'
  private readonly windowMs: number

  constructor(windowMs: number) {
    this.windowMs = windowMs
  }

  init(options: Options): void {
    // windowMs 构造时已确定；保留 init 以满足 Store 接口（express-rate-limit 会调用）
    void options
  }

  async increment(key: string): Promise<IncrementResponse> {
    const ttlSeconds = Math.max(1, Math.ceil(this.windowMs / 1000))
    const { count, resetAt } = await getCacheService().incrementCounter(
      `ratelimit:${key}`,
      ttlSeconds
    )
    return { totalHits: count, resetTime: new Date(resetAt) }
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const state = await getCacheService().getCounter(`ratelimit:${key}`)
    if (!state) return undefined
    return { totalHits: state.count, resetTime: new Date(state.resetAt) }
  }

  async decrement(): Promise<void> {
    // 现有 limiter 均未启用 skipSuccessfulRequests/skipFailedRequests，不会触发递减
  }

  async resetKey(key: string): Promise<void> {
    await getCacheService().delete(`ratelimit:${key}`)
  }
}

/** 统一注入 Redis 存储，避免每个限流器各自漏配 */
function createLimiter(options: Partial<Options>) {
  return rateLimit({
    ...options,
    store: new RedisRateLimitStore(options.windowMs ?? 60_000),
  })
}

/**
 * 登录类接口的计数维度：优先按手机号，避免攻击者更换 X-Forwarded-For/IP 绕过爆破限制；
 * 未携带手机号的接口（如管理员代登录）退回按 IP 计数。
 */
const loginKeyGenerator = (req: Request): string => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : ''
  if (phone) return `login:phone:${phone}`
  return `login:ip:${ipKeyGenerator(req.ip ?? '')}`
}

export const smsLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '请求过于频繁，请60秒后重试'
  },
  skip: (_req, res) => {
    res.setHeader('X-RateLimit-Limit', '3')
    return false
  }
})

export const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: loginKeyGenerator,
  message: {
    code: 429,
    message: '登录尝试次数过多，请15分钟后再试'
  }
})

// H12：做单接口按 IP 限流，防止脚本批量刷单/耗尽库存
export const orderCreateLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '操作过于频繁，请稍后再试'
  }
})

// M8：注册接口按 IP 限流，抑制批量注册/刷号
export const registerLimiter = createLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '注册过于频繁，请稍后再试'
  }
})

// M17：OCR 接口限流，避免高频调用阿里云产生费用与并发内存压力
export const ocrLimiter = createLimiter({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '识别请求过于频繁，请稍后再试'
  }
})

// 意见反馈提交限流：低频人工入口，按 IP 抑制脚本刷写
export const feedbackLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '提交过于频繁，请稍后再试'
  }
})

// 渠道经理入驻申请提交限流：公开表单，按 IP 抑制脚本批量提交与证照刷写
export const managerApplicationLimiter = createLimiter({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '提交过于频繁，请稍后再试'
  }
})

// 入驻进度查询：公开按手机号查状态，限流降低手机号枚举风险
export const managerApplicationStatusLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '查询过于频繁，请稍后再试'
  }
})

// 阶段 2：用户端收款码上传限流，防止脚本反复写盘
export const paymentUploadLimiter = createLimiter({  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '上传过于频繁，请稍后再试'
  }
})

// AI 工作台：识别/提交均为重操作（OCR + 多文件写库），按 IP 限流
export const aiWorkbenchLimiter = createLimiter({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '操作过于频繁，请稍后再试'
  }
})

