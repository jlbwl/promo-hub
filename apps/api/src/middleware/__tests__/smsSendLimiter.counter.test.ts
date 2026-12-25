import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Request, Response } from 'express'

/**
 * smsSendLimiter 读写同源回归。
 *
 * 线上事故形态：incrementCounter 写内存、getCounter 只读 Redis（拿不到值就一直 null），
 * 「同号 1/min、同号 5/天、同 IP 20/天」全部失效，只剩 express-rate-limit 的 3/min/IP。
 * 这里用一个 getCounter 恒为 null 的假缓存：只要限流逻辑仍依赖 getCounter 就必然漏判，
 * 依赖 incrementCounter 的返回值才能拦住。
 */

const h = vi.hoisted(() => {
  const counters = new Map<string, { count: number; resetAt: number }>()
  const cache = {
    // 故意恒为 null：模拟修复前的混合态读路径
    getCounter: vi.fn(async () => null),
    incrementCounter: vi.fn(async (key: string, ttlSeconds: number) => {
      const now = Date.now()
      const existing = counters.get(key)
      const active = existing && existing.resetAt > now
      const count = active ? existing.count + 1 : 1
      const resetAt = active ? existing.resetAt : now + ttlSeconds * 1000
      counters.set(key, { count, resetAt })
      return { count, resetAt }
    }),
  }
  return { counters, cache }
})

vi.mock('../../services/cache/index.js', () => ({ getCacheService: () => h.cache }))

import { smsSendLimiter } from '../smsSendLimiter.js'
import { smsRateLimitConfig } from '../../config/security.js'

const makeRes = () => {
  const res = { setHeader: vi.fn(), status: vi.fn(), json: vi.fn() }
  res.status.mockReturnValue(res)
  return res as unknown as Response & typeof res
}

const run = async (phone: string, ip: string) => {
  const req = { body: { phone }, ip } as unknown as Request
  const res = makeRes()
  const next = vi.fn()
  await smsSendLimiter(req, res, next)
  return { res, next, status: res.status.mock.calls[0]?.[0] }
}

const incrementedKeys = () => h.cache.incrementCounter.mock.calls.map(([key]) => key as string)

beforeEach(() => {
  vi.clearAllMocks()
  h.counters.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('smsSendLimiter：按 incrementCounter 返回值判定（读写同源）', () => {
  it('同号 1 分钟内第二次发送返回 429，且完全不依赖 getCounter', async () => {
    expect((await run('13900001001', '10.1.0.1')).next).toHaveBeenCalled()

    const second = await run('13900001001', '10.1.0.2')
    expect(second.next).not.toHaveBeenCalled()
    expect(second.status).toBe(429)
    expect(second.res.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String))
    expect(second.res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', String(smsRateLimitConfig.phonePerMinute))

    expect(h.cache.getCounter).not.toHaveBeenCalled()
    expect(incrementedKeys()).toContain('sms:rl:phone:1m:user-login:13900001001')
  })

  it('被分钟维度拦截时不再消耗后面的日维度配额', async () => {
    await run('13900001002', '10.1.1.1')
    h.cache.incrementCounter.mockClear()

    const blocked = await run('13900001002', '10.1.1.1')
    expect(blocked.status).toBe(429)

    const keys = incrementedKeys()
    expect(keys).toHaveLength(1)
    expect(keys[0]).toContain('sms:rl:phone:1m:')
  })

  it('分钟窗口过期后计数清零，可以再次发送', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'))

    expect((await run('13900001003', '10.1.2.1')).next).toHaveBeenCalled()
    expect((await run('13900001003', '10.1.2.2')).status).toBe(429)

    vi.setSystemTime(new Date(Date.now() + 61_000))
    expect((await run('13900001003', '10.1.2.3')).next).toHaveBeenCalled()
  })

  it('同一来源批量遍历号码时按来源日上限拦截', async () => {
    const ip = '10.1.3.1'
    for (let i = 0; i < smsRateLimitConfig.ipPerDay; i += 1) {
      expect((await run(`1380000${String(i).padStart(4, '0')}`, ip)).next).toHaveBeenCalled()
    }
    const blocked = await run('13899999999', ip)
    expect(blocked.status).toBe(429)
    expect(blocked.res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', String(smsRateLimitConfig.ipPerDay))
  })
})
