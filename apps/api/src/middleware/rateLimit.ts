import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import type { Request } from 'express'

/**
 * 登录类接口的计数维度：优先按手机号，避免攻击者更换 X-Forwarded-For/IP 绕过爆破限制；
 * 未携带手机号的接口（如管理员代登录）退回按 IP 计数。
 */
const loginKeyGenerator = (req: Request): string => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : ''
  if (phone) return `login:phone:${phone}`
  return `login:ip:${ipKeyGenerator(req.ip ?? '')}`
}

export const smsLimiter = rateLimit({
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

export const loginLimiter = rateLimit({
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
export const orderCreateLimiter = rateLimit({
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
export const registerLimiter = rateLimit({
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
export const ocrLimiter = rateLimit({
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
export const feedbackLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '提交过于频繁，请稍后再试'
  }
})

// 阶段 2：用户端收款码上传限流，防止脚本反复写盘
export const paymentUploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '上传过于频繁，请稍后再试'
  }
})

// 拉新落地页点击记录：公开接口，按 IP 限制枚举与刷写
export const referralTouchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '操作过于频繁，请稍后再试'
  }
})

// 实名资料提交：低频敏感操作，失败重试留出余量
export const referralVerificationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '提交过于频繁，请稍后再试'
  }
})

// 提现申请：资金操作，限制频次并配合幂等键防重复
export const referralWithdrawLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 429,
    message: '提现操作过于频繁，请稍后再试'
  }
})

