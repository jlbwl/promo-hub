/**
 * 健康检查控制器
 *
 * 分档：
 *  - live：进程能响应即可（部署/回滚时判断进程是否起来）
 *  - ready：数据库必须可用，且会话时区必须已固定为 +08:00；Redis 记一次降级（缓存层本身支持内存降级，不阻断）
 *           服务器进程时区/时钟与北京时间不一致只记降级并输出诊断，不阻断服务
 *
 * 说明：Redis 判「软失败」而不是 503，是因为鉴权层已显式支持内存降级，
 * 仅 refresh token 会随重启失效；把缓存抖动放大成整站 503 得不偿失。
 * 数据库没有降级路径，且时区错位会让 NOW()/自然日过滤整体偏移 8 小时，故判「硬失败」。
 *
 * 计数写路径单独自检：PING 通不代表 INCR/EXPIRE 可用（线上曾出现 PING 正常、
 * 计数命令全部报错，所有 Redis 限流静默跑内存）。这里用探针键真实跑一次计数写入。
 */
import type { Request, Response } from 'express'
import { getErrorMessage } from '@promo/shared'
import pool from '../db.js'
import { getCacheService } from '../services/index.js'
import logger from '../utils/logger.js'
import { checkPersistentStorage, type PersistentStorageCheck } from '../utils/persistentStorage.js'
import {
  TIMEZONE_DIAGNOSTIC_SQL,
  buildTimezoneDiagnostics,
  type TimezoneDiagnostics,
  type TimezoneRow,
} from '../utils/timezone.js'

export const DB_READY_TIMEOUT_MS = 1500
export const REDIS_READY_TIMEOUT_MS = 1000
export const COUNTER_READY_TIMEOUT_MS = 1000

interface CheckResult {
  ok: boolean
  latencyMs: number
}

interface DbCheckResult extends CheckResult {
  timezone: TimezoneDiagnostics | null
}

interface CounterCheckResult extends CheckResult {
  /** 进程内累计降级次数（次数只增不减，便于外部监控发现「一直在一个进程里计数」） */
  fallbackCount: number
}

/** 持久目录校验结果：目录必须在发布目录之外、存在且可写 */
interface StorageCheckResult extends CheckResult {
  dirs: PersistentStorageCheck['dirs']
  reasons: string[]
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

async function checkDb(): Promise<DbCheckResult> {
  const start = Date.now()
  try {
    // 一条查询同时完成连通性探测与会话时区诊断；mysql2 的查询级 timeout 会销毁该连接，避免只报错不释放
    const [rows] = await pool.query({ sql: TIMEZONE_DIAGNOSTIC_SQL, timeout: DB_READY_TIMEOUT_MS })
    const row = (rows as TimezoneRow[])[0]
    return {
      ok: true,
      latencyMs: Date.now() - start,
      timezone: row ? buildTimezoneDiagnostics(row) : null,
    }
  } catch (error) {
    logger.warn('[Health] 数据库就绪探测失败', { error: getErrorMessage(error) })
    return { ok: false, latencyMs: Date.now() - start, timezone: null }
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

/**
 * 计数写路径自检：真实跑一次 Lua 计数写入（探针键 10s 自动过期）。
 * 失败意味着限流/短信频控实际在进程内计数，必须让 /api/health 报 degraded。
 */
async function checkCounter(): Promise<CounterCheckResult> {
  const start = Date.now()
  const cache = getCacheService()
  try {
    const ok = await withTimeout(cache.counterWriteCheck(), COUNTER_READY_TIMEOUT_MS, 'counter')
    if (!ok) {
      logger.warn('[Health] Redis 计数写路径不可用（限流已降级为进程内计数）')
    }
    return { ok, latencyMs: Date.now() - start, fallbackCount: cache.getCounterStats().fallbackCount }
  } catch (error) {
    logger.warn('[Health] Redis 计数写路径探测失败（限流已降级为进程内计数）', { error: getErrorMessage(error) })
    return { ok: false, latencyMs: Date.now() - start, fallbackCount: cache.getCounterStats().fallbackCount }
  }
}

/**
 * 持久目录自检：敏感文件目录必须在发布目录之外、存在且可写。
 * 缺变量已在启动期 fail-fast，这里兜住「手工启动绕过部署脚本 / 目录被换成只读挂载」的情况。
 */
function checkStorage(): StorageCheckResult {
  const start = Date.now()
  try {
    const check = checkPersistentStorage()
    if (!check.ok) {
      logger.warn('[Health] 持久目录校验未通过', { dirs: check.reasons })
    }
    return { ok: check.ok, latencyMs: Date.now() - start, dirs: check.dirs, reasons: check.reasons }
  } catch (error) {
    logger.warn('[Health] 持久目录探测失败', { error: getErrorMessage(error) })
    return {
      ok: false,
      latencyMs: Date.now() - start,
      dirs: [],
      reasons: [`storage check failed: ${getErrorMessage(error)}`],
    }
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

/** 就绪探针：DB 硬失败 -> 503；会话时区未固定 -> 503；Redis/计数写路径/持久目录/服务器时区软失败 -> 200 + degraded */
export async function readyCheckHandler(_req: Request, res: Response): Promise<void> {
  const [db, redis, counter] = await Promise.all([checkDb(), checkRedis(), checkCounter()])
  // 文件系统校验是同步的，单独执行，避免无意义的 Promise 包装
  const storage = checkStorage()
  const { timezone, ...dbCheck } = db
  // 会话时区未固定意味着 NOW() 与日期边界可能整体偏移 8 小时，按硬失败处理
  const timezoneOk = timezone?.ok === true
  const environmentAligned =
    timezone !== null && timezone.serverAligned && timezone.clockAligned
  const ready = db.ok && timezoneOk

  // 降级项：逐条列出来，发布脚本据此展示「degraded 且具体是什么在降级」，不再统一写 ok
  const degradedReasons: string[] = []
  if (!redis.ok) degradedReasons.push('redis degraded')
  if (!counter.ok) degradedReasons.push('redis counter write degraded')
  if (!storage.ok) degradedReasons.push(...storage.reasons)
  if (timezone !== null && !environmentAligned) degradedReasons.push('server timezone not aligned')
  const degraded = degradedReasons.length > 0

  let message = 'ok'
  if (!ready) {
    message = db.ok
      ? `database timezone mismatch (session=${timezone?.sessionTimeZone ?? 'unknown'})`
      : 'database unavailable'
  } else if (degraded) {
    message = `ok (${degradedReasons.join(', ')})`
  }

  res.status(ready ? 200 : 503).json({
    code: ready ? 0 : 503,
    message,
    data: {
      ready,
      degraded,
      degradedReasons,
      checks: { db: dbCheck, redis, counter, storage, timezone },
      uptime: process.uptime()
    }
  })
}
