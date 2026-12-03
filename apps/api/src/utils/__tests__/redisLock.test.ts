import { describe, it, expect, vi, beforeEach } from 'vitest'

// 假缓存：记录锁交互，验证 withRedisLock 的持锁/释放语义
const fakeCache = {
  setIfAbsent: vi.fn<(key: string, value: unknown, ttl: number) => Promise<boolean>>(),
  releaseIfMatch: vi.fn<(key: string, expectedValue: string) => Promise<boolean>>(),
}

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => fakeCache,
}))
vi.mock('../logger.js', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import logger from '../logger.js'
import { CacheService } from '../../services/cache/CacheService.js'
import { withRedisLock } from '../redisLock.js'

const mockWarn = vi.mocked(logger.warn)

describe('redisLock / withRedisLock', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('V1-2 正常持锁：写入唯一 token，任务执行后按 token 安全释放', async () => {
    fakeCache.setIfAbsent.mockResolvedValue(true)
    fakeCache.releaseIfMatch.mockResolvedValue(true)

    const result = await withRedisLock('test:key', async () => 'ok', { retryDelayMs: 1 })

    expect(result).toBe('ok')
    // 锁值为唯一 token（非旧的固定值 1），释放时携带同一 token 比对删除
    const [, lockValue, ttl] = fakeCache.setIfAbsent.mock.calls[0]!
    expect(typeof lockValue).toBe('string')
    expect(String(lockValue)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(ttl).toBe(15)
    expect(fakeCache.releaseIfMatch).toHaveBeenCalledWith('test:key', lockValue)
    expect(mockWarn).not.toHaveBeenCalled()
  })

  it('V1-1 锁已易主：releaseIfMatch 返回 false 时打 warn 观测日志', async () => {
    fakeCache.setIfAbsent.mockResolvedValue(true)
    // 模拟临界区超时：锁已过期被他人重新获取，比对删除失败
    fakeCache.releaseIfMatch.mockResolvedValue(false)

    await withRedisLock('test:key', async () => 'ok', { retryDelayMs: 1 })

    expect(mockWarn).toHaveBeenCalledWith(
      '[Lock] 锁释放时键值已变化（锁可能已过期易主，临界区超时）',
      { key: 'test:key', ttlSeconds: 15 }
    )
  })

  it('V1-4 抢锁耗尽：降级为无锁执行且打 warn 日志（兜底行为不变）', async () => {
    fakeCache.setIfAbsent.mockResolvedValue(false)

    const task = vi.fn(async () => 'degraded')
    const result = await withRedisLock('test:busy', task, { retries: 2, retryDelayMs: 1 })

    expect(result).toBe('degraded')
    expect(task).toHaveBeenCalledTimes(1)
    expect(mockWarn).toHaveBeenCalledWith(
      '[Lock] 抢锁重试耗尽，降级为无锁执行（由数据库唯一索引/业务窗口兜底）',
      { key: 'test:busy', retries: 2 }
    )
  })

  it('V1-1/V1-3 内存降级模式：比对失败不删键，比对成功才释放', async () => {
    // 未 connect 的 CacheService 即内存模式（单进程 Map）
    const svc = new CacheService()

    expect(await svc.setIfAbsent('lock:memo', 'token-a', 60)).toBe(true)

    // 错误 token（模拟原持锁者迟到释放）：不删键，锁仍被持有
    expect(await svc.releaseIfMatch('lock:memo', 'token-b')).toBe(false)
    expect(await svc.setIfAbsent('lock:memo', 'token-b', 60)).toBe(false)

    // 正确 token：释放成功，键可被再次抢占
    expect(await svc.releaseIfMatch('lock:memo', 'token-a')).toBe(true)
    expect(await svc.setIfAbsent('lock:memo', 'token-b', 60)).toBe(true)
  })
})
