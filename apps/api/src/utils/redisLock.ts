/**
 * 基于 Redis 的跨进程互斥锁（2.1）
 *
 * 语义：
 * - 用 CacheService.setIfAbsent（SET NX EX）抢占锁，锁值为本次持有的唯一 token，
 *   TTL 到期自动释放；
 * - 释放走 releaseIfMatch「比对相等才删」：临界区超过 TTL 锁已易主时，
 *   不会误删新持锁者的键；比对失败打 warn 日志，作为临界区超时的观测信号；
 * - 抢不到时短暂重试，尽量让并发的同键请求串行；
 * - 重试耗尽退化为无锁执行并打 warn 日志：调用方必须自带数据库唯一索引 /
 *   业务窗口等兜底，这与改造前「进程内 Promise 队列 + 数据库兜底」的保证一致。
 *
 * Redis 不可用时 CacheService 自动降级为进程内 Map，单实例行为不变。
 */
import { randomUUID } from 'node:crypto'
import { getCacheService } from '../services/cache/index.js'
import logger from './logger.js'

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
  // 本次持有的唯一标识：只有比对相等才允许释放，防止误删易主后的锁
  const token = randomUUID()

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (await cache.setIfAbsent(key, token, ttlSeconds)) {
      try {
        return await task()
      } finally {
        const released = await cache.releaseIfMatch(key, token)
        if (!released) {
          // 锁已过期易主：临界区执行超过 TTL，属于需要观测的异常信号
          logger.warn('[Lock] 锁释放时键值已变化（锁可能已过期易主，临界区超时）', { key, ttlSeconds })
        }
      }
    }
    if (attempt < retries) await sleep(retryDelayMs)
  }

  // 抢锁超时：退化执行，由调用方的唯一索引 / 窗口查询兜底
  logger.warn('[Lock] 抢锁重试耗尽，降级为无锁执行（由数据库唯一索引/业务窗口兜底）', { key, retries })
  return task()
}
