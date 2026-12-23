#!/usr/bin/env tsx
/* eslint-disable no-console -- CLI 脚本：console 即用户界面，与既有 scripts 一致 */
/**
 * `lead_source` 的 PII 保留清理（留资页「最多保存 180 天 / 注册后不再单独保存 / 可撤回删除」的执行体）。
 *
 * 三条规则，全部只认 `createdAt` 这一个时钟（不掺 `expireAt`：历史行 `expireAt` 可能缺失或
 * 口径漂移，两套时钟要么该删没删、要么提前删）：
 *
 *  1. 已注册（`promoUserId` 非空）：清空 `phoneEnc`，保留 `phoneHash` / `phoneTail`。
 *     `phoneHash` 是账号侧去重锚点，随账号生命周期走；密文只服务未注册期间的回访。
 *  2. 未注册（`promoUserId IS NULL`）且 `createdAt` 早于 now-180 天：**整行删除**，连 hash 都不留。
 *  3. 已撤回（`consentRevokedAt` 非空）：清空 `phoneEnc`/`phoneHash`/`phoneTail`/`consentIp`/
 *     `consentUserAgent`，保留 `leadId` + `revoked` 骨架行，后续不得复活。
 *
 * 运行方式：**系统 cron**（见 docs/运维/AI获客系统运维交接.md §7），不用进程内定时器——
 * PM2 单实例重启会丢调度，多实例会重复执行。
 *
 * 幂等与可观测：
 * - Redis SETNX 锁（key 带日期）防重入，拿不到直接退出；Redis 不可用时默认不清理（退出码 2），
 *   人工确认无并发后可 `--force` 跳过锁。
 * - 单批 500 行，单次最多 40 批（≈2 万行）即主动停手，剩余留给下一次运行。
 * - 每次运行写一行 `lead_pii_cleanup_run`（`runDate` 唯一）：`scanned` 为命中规则并被处理的行数，
 *   `encryptedCleared` 为清空 `phoneEnc` 的行数，`rowsDeleted` 为整行删除数。同日已 `done` 再跑
 *   默认跳过（不重复计数）；`--rerun` 强制重跑并清零计数。
 * - 告警：连续 2 次失败，或最近一次成功距今 > 26 小时 → 输出 `[ALERT]` 并以退出码 3 结束。
 *   通道选「日志 + 退出码」：cron 输出重定向到 /var/log/promo-lead-pii-cleanup.log，
 *   巡检/拨测 grep `[ALERT]` 或看非 0 退出码；本机无可靠 SMTP，不接邮件/短信。
 *
 * 自包含设计（仿 cleanup-stale-unsubmitted.ts）：只依赖 dotenv + mysql2 + redis，不 import src/，
 * 因此本地仓库（apps/api/scripts/）与生产 release（api/scripts/）下都能直接跑 tsx，
 * .env 统一取脚本上级目录（两种布局下都是应用根）。
 *
 * 用法：
 *   tsx scripts/lead-pii-cleanup.ts            # 正常跑（cron 入口）
 *   tsx scripts/lead-pii-cleanup.ts --rerun    # 忽略「今日已完成」强制重跑
 *   tsx scripts/lead-pii-cleanup.ts --force    # 跳过 Redis 锁（仅人工确认无并发时）
 *   tsx scripts/lead-pii-cleanup.ts --check    # 只评估告警，不清理
 *
 * 退出码：0 正常/跳过（含今日已完成、未抢到锁）；1 清理失败；2 Redis 不可用且未 --force；3 告警。
 */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { createClient } from 'redis'

const __dirname = dirname(fileURLToPath(import.meta.url))

/** 未注册线索的保留期（天）：与留资页承诺、`expireAt` 口径一致 */
export const RETENTION_DAYS = 180
/** 单批行数 */
export const BATCH_SIZE = 500
/** 单次运行的安全上限（批数）：500 × 40 = 20000 行，超出留给下一次运行 */
export const MAX_BATCHES = 40
/** 锁 TTL：远大于单次运行耗时，异常退出后最多 6 小时自动解锁 */
export const LOCK_TTL_SECONDS = 6 * 60 * 60
export const LOCK_KEY_PREFIX = 'promo:lead_pii_cleanup:lock'
/** 最近一次成功距今超过该小时数即告警（日跑 + 2 小时余量） */
export const STALE_SUCCESS_HOURS = 26

const RUN_TABLE = 'lead_pii_cleanup_run'

export type CleanupPool = {
  query: (sql: string, params?: unknown[]) => Promise<[unknown, unknown]>
}

export type CleanupRedis = {
  set: (key: string, value: string, options: { NX: true; EX: number }) => Promise<string | null>
  eval: (
    script: string,
    options: { keys: string[]; arguments: string[] }
  ) => Promise<unknown>
}

export interface CleanupRunRow {
  // mysql2 会把 DATE/DATETIME 转成 JS Date（pool 配了 timezone: '+08:00'），
  // 单独跑 SQL 时又是字符串，两种形态都要能吃
  runDate: string | Date
  scanned: number
  encryptedCleared: number
  rowsDeleted: number
  status: string
  errorSample: string
  finishedAt: string | Date | null
}

export interface CleanupOptions {
  pool: CleanupPool
  /** 运行时钟，默认当前时间；测试注入固定值 */
  now?: Date
  batchSize?: number
  maxBatches?: number
  /** 忽略「今日已完成」强制重跑 */
  rerun?: boolean
}

export interface CleanupSummary {
  runDate: string
  skipped: boolean
  skipReason?: 'already-done'
  scanned: number
  encryptedCleared: number
  rowsDeleted: number
  batches: number
  /** 是否触达安全上限而提前停手（剩余数据留给下一次运行） */
  truncated: boolean
  alerts: string[]
}

export interface CleanupCliOptions extends Omit<CleanupOptions, 'pool'> {
  pool: CleanupPool
  redis?: CleanupRedis | null
  /** 跳过 Redis 锁（人工确认无并发时使用） */
  force?: boolean
  /** 只评估告警，不清理 */
  check?: boolean
}

export interface CleanupCliResult {
  exitCode: number
  summary?: CleanupSummary
  alerts: string[]
}

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

// 与 formatMySQLDateTime 同口径：北京墙钟（+08:00），与数据库 NOW() 存储口径一致
export function beijingDateTime(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').substring(0, 19)
}

export function beijingDate(date: Date): string {
  return beijingDateTime(date).substring(0, 10)
}

/** 保留截止线：now - 180 天（东八区墙钟），规则 2 的唯一阈值来源 */
export function retentionCutoff(now: Date): string {
  return beijingDateTime(new Date(now.getTime() - RETENTION_DAYS * DAY_MS))
}

/** 库里存的是东八区墙钟；mysql2 已按 +08:00 转成 Date，字符串形态则必须显式按 +08:00 解释 */
function parseMysqlDateTime(value: string | Date | null): Date | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  const normalized = String(value).trim().replace(' ', 'T')
  if (!normalized) return null
  const withZone = /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}+08:00`
  const parsed = new Date(withZone)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/** 运行日期在告警文案里的展示形态：Date 与字符串两种入参都归一成 YYYY-MM-DD */
export function formatRunDate(value: string | Date): string {
  if (value instanceof Date) return beijingDate(value)
  return String(value).substring(0, 10)
}

/**
 * 错误摘要：只留可排障的信息，绝不把手机号/密文/哈希写进 `errorSample`。
 * 驱动报错里常回显参数值（如唯一键冲突），所以这里按模式擦除后再截断。
 */
export function redactErrorSample(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw
    .replace(/1[3-9]\d{9}/g, '[phone]')
    .replace(/v1:[A-Za-z0-9+/=]+/g, '[cipher]')
    .replace(/\b[a-f0-9]{64}\b/gi, '[hash]')
    .slice(0, 255)
}

function rowsOf<T>(result: unknown): T[] {
  return Array.isArray(result) ? (result as T[]) : []
}

function affectedOf(result: unknown): number {
  const header = result as { affectedRows?: number } | null | undefined
  return typeof header?.affectedRows === 'number' ? header.affectedRows : 0
}

/**
 * 告警判定（纯函数，便于单测）：
 * - 连续 2 次失败（含当前这次）；
 * - 最近一次成功距今 > 26 小时（或从未成功过）。
 */
export function evaluateAlerts(runs: CleanupRunRow[], now: Date): string[] {
  const alerts: string[] = []
  const lastTwo = runs.slice(0, 2)
  if (lastTwo.length === 2 && lastTwo.every((run) => run.status === 'failed')) {
    alerts.push(
      `连续 2 次清理失败（runDate=${formatRunDate(lastTwo[1].runDate)} / ${formatRunDate(lastTwo[0].runDate)}），` +
        '查 lead_pii_cleanup_run.errorSample 与 /var/log/promo-lead-pii-cleanup.log'
    )
  }

  const lastSuccess = runs.find((run) => run.status === 'done')
  if (!lastSuccess) {
    alerts.push('尚无成功运行记录：lead_source 的 180 天清理从未成功执行过')
    return alerts
  }
  const finishedAt = parseMysqlDateTime(lastSuccess.finishedAt)
  if (!finishedAt) {
    alerts.push(
      `最近一次成功记录缺少 finishedAt（runDate=${formatRunDate(lastSuccess.runDate)}），无法判定时效`
    )
    return alerts
  }
  if (now.getTime() - finishedAt.getTime() > STALE_SUCCESS_HOURS * HOUR_MS) {
    alerts.push(
      `最近一次成功清理距今超过 ${STALE_SUCCESS_HOURS} 小时` +
        `（runDate=${formatRunDate(lastSuccess.runDate)}，finishedAt=${beijingDateTime(finishedAt)}）`
    )
  }
  return alerts
}

/** Redis SETNX 抢锁：写唯一 token，释放时比对 token 才删，避免误删易主后的锁 */
export async function acquireRunLock(
  redis: CleanupRedis,
  runDate: string,
  token: string
): Promise<boolean> {
  const key = `${LOCK_KEY_PREFIX}:${runDate}`
  const result = await redis.set(key, token, { NX: true, EX: LOCK_TTL_SECONDS })
  return result === 'OK'
}

export async function releaseRunLock(
  redis: CleanupRedis,
  runDate: string,
  token: string
): Promise<void> {
  const key = `${LOCK_KEY_PREFIX}:${runDate}`
  await redis.eval(
    'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
    { keys: [key], arguments: [token] }
  )
}

async function readRecentRuns(pool: CleanupPool, limit = 5): Promise<CleanupRunRow[]> {
  const [rows] = await pool.query(
    `SELECT runDate, scanned, encryptedCleared, rowsDeleted, status, errorSample, finishedAt
       FROM ${RUN_TABLE} ORDER BY runDate DESC LIMIT ${limit}`
  )
  return rowsOf<CleanupRunRow>(rows)
}

/** 开始/续期今日运行记录；同日已 done 且未 --rerun 时返回 false（跳过） */
async function openRunRecord(
  pool: CleanupPool,
  runDate: string,
  rerun: boolean
): Promise<boolean> {
  const [rows] = await pool.query(
    `SELECT runDate, status FROM ${RUN_TABLE} WHERE runDate = ? LIMIT 1`,
    [runDate]
  )
  const existing = rowsOf<{ status: string }>(rows)[0]

  if (existing) {
    if (existing.status === 'done' && !rerun) return false
    // 上次中断/失败：复用同日记录，计数清零后重来，避免跨次累加造成重复计数
    await pool.query(
      `UPDATE ${RUN_TABLE}
          SET scanned = 0, encryptedCleared = 0, rowsDeleted = 0,
              status = 'running', errorSample = '', startedAt = NOW(3), finishedAt = NULL
        WHERE runDate = ?`,
      [runDate]
    )
    return true
  }

  await pool.query(
    `INSERT INTO ${RUN_TABLE} (runDate, scanned, encryptedCleared, rowsDeleted, status, errorSample, startedAt)
     VALUES (?, 0, 0, 0, 'running', '', NOW(3))`,
    [runDate]
  )
  return true
}

async function closeRunRecord(
  pool: CleanupPool,
  runDate: string,
  patch: { status: string; scanned: number; encryptedCleared: number; rowsDeleted: number; errorSample?: string }
): Promise<void> {
  await pool.query(
    `UPDATE ${RUN_TABLE}
        SET status = ?, scanned = ?, encryptedCleared = ?, rowsDeleted = ?,
            errorSample = ?, finishedAt = NOW(3)
      WHERE runDate = ?`,
    [patch.status, patch.scanned, patch.encryptedCleared, patch.rowsDeleted, patch.errorSample ?? '', runDate]
  )
}

const placeholders = (count: number): string => new Array(count).fill('?').join(', ')

/**
 * 执行一次清理（不含锁，便于单测直接调用）。
 * 失败时把本次已累计的计数与脱敏后的错误写进运行记录，再向上抛。
 */
export async function runLeadPiiCleanup(options: CleanupOptions): Promise<CleanupSummary> {
  const { pool } = options
  const now = options.now ?? new Date()
  const batchSize = options.batchSize ?? BATCH_SIZE
  const maxBatches = options.maxBatches ?? MAX_BATCHES
  const rerun = options.rerun === true

  const runDate = beijingDate(now)
  const cutoff = retentionCutoff(now)

  const opened = await openRunRecord(pool, runDate, rerun)
  if (!opened) {
    const alerts = evaluateAlerts(await readRecentRuns(pool), now)
    return {
      runDate,
      skipped: true,
      skipReason: 'already-done',
      scanned: 0,
      encryptedCleared: 0,
      rowsDeleted: 0,
      batches: 0,
      truncated: false,
      alerts,
    }
  }

  let remaining = maxBatches
  let batches = 0
  let scanned = 0
  let encryptedCleared = 0
  let rowsDeleted = 0
  let truncated = false

  try {
    // 规则 1：已注册 → 清 phoneEnc，保留 phoneHash / phoneTail
    let ruleDone = false
    while (remaining > 0 && !ruleDone) {
      const [rows] = await pool.query(
        `SELECT leadId FROM lead_source
          WHERE promoUserId IS NOT NULL AND phoneEnc IS NOT NULL
          ORDER BY createdAt ASC, leadId ASC
          LIMIT ${batchSize}`
      )
      const ids = rowsOf<{ leadId: string }>(rows).map((row) => row.leadId)
      if (ids.length === 0) {
        ruleDone = true
        break
      }

      remaining -= 1
      batches += 1
      scanned += ids.length
      const updated = await pool.query(
        `UPDATE lead_source SET phoneEnc = NULL
          WHERE promoUserId IS NOT NULL AND phoneEnc IS NOT NULL
            AND leadId IN (${placeholders(ids.length)})`,
        ids
      )
      encryptedCleared += affectedOf(updated[0])
      if (ids.length < batchSize) ruleDone = true
    }
    if (!ruleDone) {
      // 预算耗尽时多半还有剩，按"可能截断"处理并提示
      const [probe] = await pool.query(
        `SELECT leadId FROM lead_source
          WHERE promoUserId IS NOT NULL AND phoneEnc IS NOT NULL LIMIT 1`
      )
      if (rowsOf(probe).length > 0) truncated = true
    }

    // 规则 3：已撤回 → 清空全部 PII 列，保留骨架行（先于规则 2 无影响：规则 2 已排除撤回行）
    ruleDone = false
    while (remaining > 0 && !ruleDone) {
      const [rows] = await pool.query(
        `SELECT leadId, phoneEnc FROM lead_source
          WHERE consentRevokedAt IS NOT NULL
            AND (phoneEnc IS NOT NULL OR phoneHash IS NOT NULL OR phoneTail <> ''
                 OR consentIp <> '' OR consentUserAgent <> '')
          ORDER BY createdAt ASC, leadId ASC
          LIMIT ${batchSize}`
      )
      const hit = rowsOf<{ leadId: string; phoneEnc: string | null }>(rows)
      if (hit.length === 0) {
        ruleDone = true
        break
      }

      remaining -= 1
      batches += 1
      scanned += hit.length
      const ids = hit.map((row) => row.leadId)
      await pool.query(
        `UPDATE lead_source
            SET phoneEnc = NULL, phoneHash = NULL, phoneTail = '',
                consentIp = '', consentUserAgent = ''
          WHERE consentRevokedAt IS NOT NULL AND leadId IN (${placeholders(ids.length)})`,
        ids
      )
      encryptedCleared += hit.filter((row) => row.phoneEnc !== null).length
      if (hit.length < batchSize) ruleDone = true
    }
    if (!ruleDone) {
      const [probe] = await pool.query(
        `SELECT leadId FROM lead_source
          WHERE consentRevokedAt IS NOT NULL
            AND (phoneEnc IS NOT NULL OR phoneHash IS NOT NULL OR phoneTail <> ''
                 OR consentIp <> '' OR consentUserAgent <> '')
          LIMIT 1`
      )
      if (rowsOf(probe).length > 0) truncated = true
    }

    // 规则 2：未注册且超过 180 天 → 整行删除（不保留 hash）
    ruleDone = false
    while (remaining > 0 && !ruleDone) {
      const [rows] = await pool.query(
        `SELECT leadId FROM lead_source
          WHERE createdAt < ? AND promoUserId IS NULL AND consentRevokedAt IS NULL
          ORDER BY createdAt ASC LIMIT ${batchSize}`,
        [cutoff]
      )
      const ids = rowsOf<{ leadId: string }>(rows).map((row) => row.leadId)
      if (ids.length === 0) {
        ruleDone = true
        break
      }

      remaining -= 1
      batches += 1
      scanned += ids.length
      const deleted = await pool.query(
        `DELETE FROM lead_source
          WHERE createdAt < ? AND promoUserId IS NULL AND consentRevokedAt IS NULL
            AND leadId IN (${placeholders(ids.length)})`,
        [cutoff, ...ids]
      )
      rowsDeleted += affectedOf(deleted[0])
      if (ids.length < batchSize) ruleDone = true
    }
    if (!ruleDone) {
      const [probe] = await pool.query(
        `SELECT leadId FROM lead_source
          WHERE createdAt < ? AND promoUserId IS NULL AND consentRevokedAt IS NULL LIMIT 1`,
        [cutoff]
      )
      if (rowsOf(probe).length > 0) truncated = true
    }

    await closeRunRecord(pool, runDate, {
      status: 'done',
      scanned,
      encryptedCleared,
      rowsDeleted,
    })

    const alerts = evaluateAlerts(await readRecentRuns(pool), now)
    return {
      runDate,
      skipped: false,
      scanned,
      encryptedCleared,
      rowsDeleted,
      batches,
      truncated,
      alerts,
    }
  } catch (error) {
    const errorSample = redactErrorSample(error)
    try {
      await closeRunRecord(pool, runDate, {
        status: 'failed',
        scanned,
        encryptedCleared,
        rowsDeleted,
        errorSample,
      })
    } catch (recordError) {
      // 记录失败不能掩盖原始错误（排障要真实原因）
      console.error(`[lead-pii-cleanup] 写失败记录失败：${redactErrorSample(recordError)}`)
    }
    const alerts = evaluateAlerts(await readRecentRuns(pool), now)
    const wrapped = new Error(errorSample)
    ;(wrapped as Error & { alerts?: string[] }).alerts = alerts
    throw wrapped
  }
}

function printSummary(summary: CleanupSummary): void {
  console.log(
    `[lead-pii-cleanup] 完成 runDate=${summary.runDate} 批次数=${summary.batches} ` +
      `scanned=${summary.scanned} encryptedCleared=${summary.encryptedCleared} rowsDeleted=${summary.rowsDeleted}`
  )
  if (summary.truncated) {
    console.warn(
      `[lead-pii-cleanup] 已触达安全上限 ${MAX_BATCHES} 批（${MAX_BATCHES * BATCH_SIZE} 行），` +
        '剩余数据留待下一次运行'
    )
  }
}

function printAlerts(alerts: string[]): void {
  for (const alert of alerts) console.error(`[ALERT] ${alert}`)
}

/**
 * CLI 编排：锁 → 清理（或只评估告警）→ 释放锁。
 * 返回值决定进程退出码，便于 cron 侧用非 0 识别异常。
 */
export async function runCleanupCli(options: CleanupCliOptions): Promise<CleanupCliResult> {
  const now = options.now ?? new Date()
  const runDate = beijingDate(now)

  if (options.check) {
    const alerts = evaluateAlerts(await readRecentRuns(options.pool), now)
    printAlerts(alerts)
    return { exitCode: alerts.length > 0 ? 3 : 0, alerts }
  }

  const lockToken = `${process.pid}-${now.getTime()}`
  if (!options.force) {
    if (!options.redis) {
      console.error('[lead-pii-cleanup] Redis 不可用，未加锁不执行清理；确认无并发后可 --force')
      return { exitCode: 2, alerts: [] }
    }
    const acquired = await acquireRunLock(options.redis, runDate, lockToken)
    if (!acquired) {
      console.warn(`[lead-pii-cleanup] 未抢到锁（${LOCK_KEY_PREFIX}:${runDate}），已有实例在跑，本次退出`)
      return { exitCode: 0, alerts: [] }
    }
  }

  try {
    const summary = await runLeadPiiCleanup(options)
    if (summary.skipped) {
      console.log(`[lead-pii-cleanup] runDate=${summary.runDate} 已成功跑过，本次跳过（--rerun 可强制重跑）`)
      printAlerts(summary.alerts)
      return { exitCode: summary.alerts.length > 0 ? 3 : 0, summary, alerts: summary.alerts }
    }
    printSummary(summary)
    printAlerts(summary.alerts)
    return { exitCode: summary.alerts.length > 0 ? 3 : 0, summary, alerts: summary.alerts }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[lead-pii-cleanup] 清理失败（已写入 run 记录）：${message}`)
    printAlerts(((error as Error & { alerts?: string[] }).alerts ?? []).concat('本次清理失败'))
    return { exitCode: 1, alerts: [] }
  } finally {
    if (!options.force && options.redis) {
      try {
        await releaseRunLock(options.redis, runDate, lockToken)
      } catch (error) {
        console.warn(`[lead-pii-cleanup] 释放锁失败：${redactErrorSample(error)}`)
      }
    }
  }
}

export interface ParsedArgs {
  rerun: boolean
  force: boolean
  check: boolean
}

export function parseArgs(argv: string[]): ParsedArgs {
  return {
    rerun: argv.includes('--rerun'),
    force: argv.includes('--force'),
    check: argv.includes('--check'),
  }
}

async function main(): Promise<number> {
  // quiet: dotenv v17 默认会打印 "injected env (N) from .env"，cron 日志里是纯噪音
  dotenv.config({ path: join(__dirname, '..', '.env'), quiet: true })
  const args = parseArgs(process.argv.slice(2))

  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'promo_db',
    charset: 'utf8mb4',
    connectionLimit: 3,
    timezone: '+08:00',
    // mysql2 3.26+ 默认禁止非 TLS 连接自动获取服务器 RSA 公钥，显式打开以保持升级前的认证行为
    allowPublicKeyRetrieval: true,
  })

  // 锁用独立短连接：清理本身可能跑几分钟，锁连接不参与业务查询
  let redis: RedisClientLike | null = null
  try {
    redis = await connectRedis()
    const result = await runCleanupCli({
      pool: pool as unknown as CleanupPool,
      redis,
      rerun: args.rerun,
      force: args.force,
      check: args.check,
    })
    return result.exitCode
  } finally {
    if (redis) {
      try {
        await redis.quit()
      } catch {
        // 退出阶段关连接失败不影响结果
      }
    }
    await pool.end()
  }
}

type RedisClientLike = CleanupRedis & { quit: () => Promise<unknown> }

async function connectRedis(): Promise<RedisClientLike | null> {
  const client = createClient({
    socket: {
      host: process.env.REDIS_HOST || 'localhost',
      port: parseInt(process.env.REDIS_PORT || '6379', 10),
      connectTimeout: 3000,
      // 脚本不做后台重连：连不上就按"不可用"处理，交由退出码与日志暴露
      reconnectStrategy: () => false,
    },
    password: process.env.REDIS_PASSWORD || undefined,
    database: parseInt(process.env.REDIS_DB || '0', 10),
  })
  client.on('error', (error: Error) => {
    console.warn(`[lead-pii-cleanup] Redis 错误：${redactErrorSample(error)}`)
  })
  try {
    await client.connect()
  } catch (error) {
    console.warn(`[lead-pii-cleanup] Redis 连接失败：${redactErrorSample(error)}`)
    try {
      await client.quit()
    } catch {
      // 未建立连接时 quit 可能抛错，忽略
    }
    return null
  }
  return client as unknown as CleanupRedis & { quit: () => Promise<unknown> }
}

const invokedDirectly =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      console.error(`[lead-pii-cleanup] 未捕获异常：${redactErrorSample(error)}`)
      process.exitCode = 1
    })
}
