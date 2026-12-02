/**
 * 基于 Redis 的跨进程互斥锁（2.1）
 *
 * 语义：
 * - 用 CacheService.setIfAbsent（SET NX EX）抢占锁，TTL 到期自动释放；
 * - 抢不到时短暂重试，尽量让并发的同键请求串行；
 * - 重试耗尽退化为无锁执行：调用方必须自带数据库唯一索引 / 业务窗口等兜底，
 *   这与改造前「进程内 Promise 队列 + 数据库兜底」的保证一致。
 *
 * Redis 不可用时 CacheService 自动降级为进程内 Map，单实例行为不变。
 */
import { getCacheService } from '../services/cache/index.js'

const DEFAULT_TTL_SECONDS = 15
const DEFAULT_RETRIES = 40
const DEFAULT_RETRY_DELAY_MS = 50

export interface RedisLockOptions {
  /** 锁自动过期时间（秒），必须大于临界区最长耗时 */
  ttlSeconds?: number
  /** 抢锁重试次数 */
  retries?: number
  /** 每次重试间隔（毫秒） */
  retryDelayMs?: number
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function withRedisLock<T>(
  key: string,
  task: () => Promise<T>,
  options: RedisLockOptions = {}
): Promise<T> {
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS
  const retries = options.retries ?? DEFAULT_RETRIES
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  const cache = getCacheService()

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (await cache.setIfAbsent(key, 1, ttlSeconds)) {
      try {
        return await task()
      } finally {
        await cache.delete(key)
      }
    }
    if (attempt < retries) await sleep(retryDelayMs)
  }

  // 抢锁超时：退化执行，由调用方的唯一索引 / 窗口查询兜底
  return task()
}
