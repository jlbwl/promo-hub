/**
 * 健康检查控制器
 *
 * 分档：
 *  - live：进程能响应即可（部署/回滚时判断进程是否起来）
 *  - ready：数据库必须可用；Redis 记一次降级（缓存层本身支持内存降级，不阻断）
 *
 * 说明：Redis 判「软失败」而不是 503，是因为鉴权层已显式支持内存降级，
 * 仅 refresh token 会随重启失效；把缓存抖动放大成整站 503 得不偿失。
 * 数据库没有降级路径，故判「硬失败」。
 */
import type { Request, Response } from 'express'
import { getErrorMessage } from '@promo/shared'
import pool from '../db.js'
import { getCacheService } from '../services/index.js'
import logger from '../utils/logger.js'

export const DB_READY_TIMEOUT_MS = 1500
export const REDIS_READY_TIMEOUT_MS = 1000

interface CheckResult {
  ok: boolean
  latencyMs: number
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms)
    promise.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      error => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function checkDb(): Promise<CheckResult> {
  const start = Date.now()
  try {
    // mysql2 的查询级 timeout 会销毁该连接，避免只报错不释放
    await pool.query({ sql: 'SELECT 1', timeout: DB_READY_TIMEOUT_MS })
    return { ok: true, latencyMs: Date.now() - start }
  } catch (error) {
    logger.warn('[Health] 数据库就绪探测失败', { error: getErrorMessage(error) })
    return { ok: false, latencyMs: Date.now() - start }
  }
}

async function checkRedis(): Promise<CheckResult> {
  const start = Date.now()
  try {
    const cache = getCacheService()
    const ok = await withTimeout(cache.healthCheck(), REDIS_READY_TIMEOUT_MS, 'redis')
    return { ok, latencyMs: Date.now() - start }
  } catch (error) {
    logger.warn('[Health] Redis 就绪探测失败（降级为内存缓存）', { error: getErrorMessage(error) })
    return { ok: false, latencyMs: Date.now() - start }
  }
}

/** 存活探针：只看进程是否能响应，恒 200 */
export function liveCheckHandler(_req: Request, res: Response): void {
  res.json({
    code: 0,
    message: 'ok',
    data: { uptime: process.uptime() }
  })
}

/** 就绪探针：DB 硬失败 -> 503；Redis 软失败 -> 200 + degraded */
export async function readyCheckHandler(_req: Request, res: Response): Promise<void> {
  const [db, redis] = await Promise.all([checkDb(), checkRedis()])
  const ready = db.ok
  const degraded = !redis.ok
  res.status(ready ? 200 : 503).json({
    code: ready ? 0 : 503,
    message: ready ? (degraded ? 'ok (redis degraded)' : 'ok') : 'database unavailable',
    data: {
      ready,
      degraded,
      checks: { db, redis },
      uptime: process.uptime()
    }
  })
}
