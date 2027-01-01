/**
 * 数据库时间口径工具。
 *
 * 项目约定：MySQL DATETIME 存北京时间墙钟（UTC+08:00）。
 * mysql2 的 `timezone` 选项只影响 JS Date 与字符串之间的换算，
 * 不会改变连接上的会话时区，因此每个物理连接都必须显式
 * `SET SESSION time_zone = '+08:00'`，不能依赖 RDS 参数组或服务器时区。
 */

export const DB_TIME_ZONE = '+08:00'
export const DB_TIME_ZONE_OFFSET_SECONDS = 8 * 60 * 60

const BEIJING_OFFSET_MS = DB_TIME_ZONE_OFFSET_SECONDS * 1000

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 北京时间墙钟（YYYY-MM-DD HH:mm:ss）。
 * 始终按 UTC+8 计算，不受进程 TZ / 服务器系统时区影响。
 */
export function formatBeijingDateTime(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS)
  return [
    `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`,
    `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`,
  ].join(' ')
}

/** 北京时间日期键（YYYY-MM-DD），用于自然日边界、按日分组与任务 runKey */
export function beijingDateKey(date: Date = new Date()): string {
  return formatBeijingDateTime(date).slice(0, 10)
}

/**
 * 任意时间值 → 北京墙钟文本（YYYY-MM-DD HH:mm:ss），空值/非法返回 ''。
 *
 * 全仓唯一的「展示/导出用北京时间」实现（原 data/utils.toBeijingText 与
 * marketingLink.controller 里的同名函数已合并到这里）：
 * - 无时区信息的墙钟串（'YYYY-MM-DD HH:mm:ss'、'YYYY-MM-DD'）按 +08:00 解释，原样返回；
 * - 带 Z / ±HH:mm 的 ISO 串按其真实时刻换算成北京时间；
 * - Date 直接按 UTC+8 输出。
 */
export function toBeijingWallClockText(value: string | Date | null | undefined): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(normalizeWallClockZone(String(value).trim()))
  return Number.isNaN(date.getTime()) ? '' : formatBeijingDateTime(date)
}

/** 无时区信息的时间文本补 +08:00；带 Z / 偏移的原样保留 */
function normalizeWallClockZone(text: string): string {
  if (!text) return text
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return text
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T00:00:00+08:00`
  return `${text.replace(' ', 'T')}+08:00`
}

/** 北京时间紧凑时间戳（YYYYMMDDHHmmss），用于业务编号 */
export function beijingCompactStamp(date: Date = new Date()): string {
  return formatBeijingDateTime(date).replace(/[-: ]/g, '')
}

/**
 * 合并「连通性探测 + 会话时区诊断」的只读 SQL。
 * NOW()/UTC_TIMESTAMP() 都以会话时区为准，可直接反映 SET SESSION 是否生效。
 */
export const TIMEZONE_DIAGNOSTIC_SQL = `
  SELECT
    1 AS ping,
    @@session.time_zone AS sessionTimeZone,
    @@global.time_zone AS globalTimeZone,
    @@system_time_zone AS systemTimeZone,
    DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i:%s') AS dbNow,
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s') AS dbUtcNow,
    TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS dbOffsetSeconds
`

export interface TimezoneRow {
  sessionTimeZone: string
  globalTimeZone: string
  systemTimeZone: string
  dbNow: string
  dbUtcNow: string
  dbOffsetSeconds: number | string
}

export interface TimezoneDiagnostics {
  /** 会话时区是否已被固定为 +08:00 */
  ok: boolean
  sessionTimeZone: string
  globalTimeZone: string
  systemTimeZone: string
  dbNow: string
  dbUtcNow: string
  dbOffsetSeconds: number
  /** 进程本地时间（用于暴露服务器 TZ，不是业务展示口径） */
  serverLocalTime: string
  serverTimeZone: string
  serverOffsetSeconds: number
  /** 服务器进程时区是否与北京时间一致 */
  serverAligned: boolean
  /** DB NOW()（按 +08:00 解释）与服务器绝对时间的差值，秒 */
  dbNowVsServerSeconds: number
  /** 数据库与服务器时钟是否基本同步（容忍 120 秒偏差） */
  clockAligned: boolean
}

/** 按进程本地时区序列化，仅用于诊断服务器环境 */
export function formatServerLocalTime(date: Date): string {
  return [
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`,
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  ].join(' ')
}

function getServerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'
  } catch {
    return 'unknown'
  }
}

/** DATETIME 是北京时间墙钟，显式按 +08:00 解析，避免受进程 TZ 影响 */
function parseBeijingWallClock(value: string): number {
  return Date.parse(`${value.replace(' ', 'T')}+08:00`)
}

export function buildTimezoneDiagnostics(row: TimezoneRow, now = new Date()): TimezoneDiagnostics {
  const dbOffsetSeconds = Number(row.dbOffsetSeconds)
  const serverOffsetSeconds = -now.getTimezoneOffset() * 60
  const dbNowMs = parseBeijingWallClock(row.dbNow)
  const dbNowVsServerSeconds = Number.isFinite(dbNowMs)
    ? Math.round((dbNowMs - now.getTime()) / 1000)
    : Number.NaN

  return {
    ok: row.sessionTimeZone === DB_TIME_ZONE && dbOffsetSeconds === DB_TIME_ZONE_OFFSET_SECONDS,
    sessionTimeZone: row.sessionTimeZone,
    globalTimeZone: row.globalTimeZone,
    systemTimeZone: row.systemTimeZone,
    dbNow: row.dbNow,
    dbUtcNow: row.dbUtcNow,
    dbOffsetSeconds,
    serverLocalTime: formatServerLocalTime(now),
    serverTimeZone: getServerTimeZone(),
    serverOffsetSeconds,
    serverAligned: serverOffsetSeconds === DB_TIME_ZONE_OFFSET_SECONDS,
    dbNowVsServerSeconds,
    clockAligned: Number.isFinite(dbNowVsServerSeconds) && Math.abs(dbNowVsServerSeconds) <= 120,
  }
}

/** 回调式连接的最小接口：mysql2/promise 连接池的 'connection' 事件传出的是底层回调式连接 */
export interface CallbackQueryableConnection {
  query(sql: string, callback: (error: Error | null) => void): unknown
}

/**
 * 在新建物理连接上固定会话时区。
 * 必须使用回调式 query：对底层 Connection.query 的返回值调用 .catch/await
 * 会触发 mysql2 的 thenable 告警并同步抛错，导致进程启动失败。
 */
export function applySessionTimeZone(
  connection: CallbackQueryableConnection,
  onError: (error: unknown) => void
): void {
  connection.query(`SET SESSION time_zone = '${DB_TIME_ZONE}'`, error => {
    if (error) onError(error)
  })
}
