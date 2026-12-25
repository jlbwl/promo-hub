import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * 计数器（固定窗口限流底座）单测。
 *
 * 线上事故：incrementCounter 用 `EXPIRE key ttl NX`（Redis 7.0 语法），服务器 6.2
 * 回 `ERR wrong number of arguments for 'expire' command` 后静默退回内存；
 * 而 getCounter 仍然只读 Redis，读写不同源，短信同号/同 IP 维度限流全部失效。
 *
 * 这里覆盖：Lua 脚本路径、首次/重复计数、命令报错降级、Redis 已连接但命令失败的
 * 混合态（回归重点）、退避后自动恢复、写路径自检。
 * 全部用假的 redis client，不依赖真实 Redis。
 */

const h = vi.hoisted(() => {
  const client = {
    connect: vi.fn(async () => undefined),
    on: vi.fn(),
    quit: vi.fn(async () => undefined),
    ping: vi.fn(async () => 'PONG'),
    info: vi.fn(async () => '# Server\r\nredis_version:6.2.22\r\n'),
    eval: vi.fn(),
    get: vi.fn(),
    pTTL: vi.fn(),
    del: vi.fn(),
  }
  return { client, createClient: vi.fn(() => client) }
})

vi.mock('redis', () => ({ createClient: h.createClient }))
vi.mock('../../../utils/logger.js', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import logger from '../../../utils/logger.js'
import { CacheService } from '../CacheService.js'

const REDIS_CONFIG = { host: '127.0.0.1', port: 6379 }

let svc: CacheService | null = null

async function createConnected(): Promise<CacheService> {
  svc = new CacheService(REDIS_CONFIG)
  await svc.connect()
  return svc
}

/** 取最近一次 eval 调用：[脚本, { keys, arguments }] */
function lastEvalCall(): [string, { keys: string[]; arguments: string[] }] {
  const calls = h.client.eval.mock.calls
  const [script, options] = calls[calls.length - 1] as [string, { keys: string[]; arguments: string[] }]
  return [script, options]
}

beforeEach(() => {
  vi.clearAllMocks()
  h.client.info.mockResolvedValue('# Server\r\nredis_version:6.2.22\r\n')
})

afterEach(async () => {
  vi.useRealTimers()
  if (svc) {
    await svc.disconnect()
    svc = null
  }
})

describe('CacheService.incrementCounter（Lua 固定窗口）', () => {
  it('首次计数：Lua 脚本一次带回 count 与 PTTL，并设置 TTL', async () => {
    h.client.eval.mockResolvedValue([1, 60_000])
    const cache = await createConnected()

    const before = Date.now()
    const state = await cache.incrementCounter('ratelimit:login:ip:1.1.1.1', 60)

    expect(state.count).toBe(1)
    expect(state.resetAt).toBeGreaterThanOrEqual(before + 59_000)
    expect(state.resetAt).toBeLessThanOrEqual(Date.now() + 60_000)
    expect(h.client.eval).toHaveBeenCalledTimes(1)

    const [script, options] = lastEvalCall()
    // 关键回归：不能再出现 Redis 7 才支持的 EXPIRE ... NX
    expect(script).toContain("redis.call('INCR'")
    expect(script).toContain("redis.call('PEXPIRE'")
    expect(script).not.toMatch(/EXPIRE[^\n]*NX/)
    expect(options.keys).toEqual(['promo:ratelimit:login:ip:1.1.1.1'])
    expect(options.arguments).toEqual(['60000'])
  })

  it('重复计数：窗口内只累加、不续期（TTL 只在没有过期时间时补一次）', async () => {
    h.client.eval.mockResolvedValue([4, 45_000])
    const cache = await createConnected()

    const before = Date.now()
    const state = await cache.incrementCounter('ratelimit:order:create:1.1.1.1', 600)

    expect(state.count).toBe(4)
    // 重置时间来自 PTTL，而不是 ttl 全额，避免窗口被续期
    expect(state.resetAt).toBeGreaterThanOrEqual(before + 44_000)
    expect(state.resetAt).toBeLessThanOrEqual(Date.now() + 45_000)
    expect(lastEvalCall()[0]).toContain('if pttl < 0')
  })
})

describe('CacheService 计数降级（Redis 已连接但命令失败）', () => {
  it('命令报错时降级内存，且读写同源（不会「写内存、读 Redis」）', async () => {
    h.client.eval.mockRejectedValue(new Error("ERR wrong number of arguments for 'expire' command"))
    const cache = await createConnected()

    const first = await cache.incrementCounter('sms:rl:phone:1m:user-login:13900000001', 60)
    expect(first.count).toBe(1)

    // 修复前：这里会去读 Redis 拿到 null，读永远为空，限流整体失效
    const read = await cache.getCounter('sms:rl:phone:1m:user-login:13900000001')
    expect(read?.count).toBe(1)
    expect(h.client.get).not.toHaveBeenCalled()

    // 降级计数继续在内存累加，且退避期内不再打 Redis
    const second = await cache.incrementCounter('sms:rl:phone:1m:user-login:13900000001', 60)
    expect(second.count).toBe(2)
    expect(h.client.eval).toHaveBeenCalledTimes(1)

    expect(cache.getCounterStats()).toMatchObject({ degraded: true, fallbackCount: 1 })
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      expect.stringContaining('计数通道降级'),
      expect.objectContaining({ error: expect.stringContaining('wrong number of arguments') })
    )
  })

  it('降级日志按分钟节流，连续失败不会刷爆日志', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'))
    h.client.eval.mockRejectedValue(new Error('LOADING Redis is loading the dataset in memory'))
    const cache = await createConnected()

    for (let i = 0; i < 5; i += 1) {
      // 每轮都把时间推过退避期，强制重新尝试 Redis 并再次失败
      vi.setSystemTime(new Date(Date.now() + 11_000))
      await cache.incrementCounter(`ratelimit:bucket:${i}`, 60)
    }

    const degradedLogs = vi
      .mocked(logger.error)
      .mock.calls.filter(([, meta]) => Boolean(meta && 'degradedCount' in (meta as object)))
    expect(degradedLogs).toHaveLength(1)
    expect(cache.getCounterStats().fallbackCount).toBe(5)
  })

  it('退避期结束后自动重试 Redis，恢复后读写整体切回 Redis', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T00:00:00.000Z'))
    h.client.eval.mockRejectedValueOnce(new Error('READONLY 实例只读'))
    const cache = await createConnected()

    expect((await cache.incrementCounter('ratelimit:ai:1', 60)).count).toBe(1)
    expect(cache.getCounterStats().degraded).toBe(true)

    // 退避期内：全部走内存
    expect((await cache.incrementCounter('ratelimit:ai:1', 60)).count).toBe(2)
    expect(h.client.eval).toHaveBeenCalledTimes(1)

    // 退避期结束：重新尝试 Redis，成功后解除降级
    h.client.eval.mockResolvedValue([5, 30_000])
    vi.setSystemTime(new Date(Date.now() + 11_000))
    const recovered = await cache.incrementCounter('ratelimit:ai:1', 60)
    expect(recovered.count).toBe(5)
    expect(h.client.eval).toHaveBeenCalledTimes(2)
    expect(cache.getCounterStats().degraded).toBe(false)

    // 读路径同样切回 Redis
    h.client.get.mockResolvedValue('5')
    h.client.pTTL.mockResolvedValue(30_000)
    expect(await cache.getCounter('ratelimit:ai:1')).toMatchObject({ count: 5 })
  })

  it('Redis 未连接时全部走内存，不发起任何 Redis 命令', async () => {
    svc = new CacheService(REDIS_CONFIG)
    const cache = svc

    expect((await cache.incrementCounter('ratelimit:memo:1', 60)).count).toBe(1)
    expect((await cache.incrementCounter('ratelimit:memo:1', 60)).count).toBe(2)
    expect((await cache.getCounter('ratelimit:memo:1'))?.count).toBe(2)

    expect(h.createClient).not.toHaveBeenCalled()
    expect(h.client.eval).not.toHaveBeenCalled()
    expect(h.client.get).not.toHaveBeenCalled()
  })
})

describe('CacheService 计数写路径自检与能力探测', () => {
  it('探针写入成功：返回 true、不置降级，探针键带 TTL', async () => {
    h.client.eval.mockResolvedValue([1, 10_000])
    const cache = await createConnected()

    await expect(cache.counterWriteCheck()).resolves.toBe(true)

    const [, options] = lastEvalCall()
    expect(options.keys[0]).toContain('promo:health:counter:probe:')
    expect(options.arguments).toEqual(['10000'])
    expect(cache.getCounterStats().degraded).toBe(false)
  })

  it('探针写入失败：返回 false 且置降级，供 /api/health 读取', async () => {
    h.client.eval.mockRejectedValue(new Error('ERR unknown command `EVAL`'))
    const cache = await createConnected()

    await expect(cache.counterWriteCheck()).resolves.toBe(false)
    expect(cache.getCounterStats()).toMatchObject({ degraded: true, fallbackCount: 1 })
    expect(cache.getCounterStats().lastDegradedAt).not.toBeNull()
  })

  it('Redis 未连接时写路径自检直接失败（不再假装健康）', async () => {
    svc = new CacheService(REDIS_CONFIG)
    await expect(svc.counterWriteCheck()).resolves.toBe(false)
  })

  it('启动能力探测：Redis 6.x 可用 Lua 计数，但明确告警不支持 EXPIRE 选项', async () => {
    const cache = await createConnected()

    const capability = await cache.probeCapabilities()
    expect(capability).toEqual({ version: '6.2.22', counterScriptSupported: true })
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.stringContaining('不支持 EXPIRE 的 NX/XX/GT/LT 选项'),
      expect.objectContaining({ version: '6.2.22' })
    )
  })

  it('启动能力探测：版本过低时 strong 告警（Lua 脚本不可用）', async () => {
    h.client.info.mockResolvedValue('# Server\r\nredis_version:2.4.10\r\n')
    const cache = await createConnected()

    const capability = await cache.probeCapabilities()
    expect(capability.counterScriptSupported).toBe(false)
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      expect.stringContaining('Redis 版本过低'),
      expect.objectContaining({ version: '2.4.10' })
    )
  })
})
