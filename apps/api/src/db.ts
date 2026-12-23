import mysql, { type RowDataPacket } from 'mysql2/promise'
import dotenv from 'dotenv'
import { getErrorMessage } from '@promo/shared'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import logger from './utils/logger.js'
import {
  DB_TIME_ZONE,
  TIMEZONE_DIAGNOSTIC_SQL,
  applySessionTimeZone,
  buildTimezoneDiagnostics,
  type TimezoneDiagnostics,
  type TimezoneRow,
} from './utils/timezone.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
// 测试态禁止加载本机 .env：单测只使用 test-setup 固定的环境变量
if (process.env.NODE_ENV !== 'test') {
  dotenv.config({ path: join(__dirname, '..', '.env') })
}

const SLOW_QUERY_THRESHOLD = 1000
const isDev = process.env.NODE_ENV !== 'production'
// M19：查询级超时（mysql2 触发后会销毁该连接，避免 Promise.race 只报错不释放连接）
const QUERY_TIMEOUT_MS = 20000
// 启动时的时区诊断要快速失败，避免部署卡在连库阶段
const TIMEZONE_CHECK_TIMEOUT_MS = 5000
// M19：等待队列上限，超限直接快速失败，避免请求无限堆积
const POOL_QUEUE_LIMIT = 100

// DB 模块日志：常规查询日志仅开发环境输出（生产避免 SQL 日志刷盘），慢查询/错误始终输出
const dbLogger = {
  info: (msg: string, meta?: Record<string, unknown>) => {
    if (isDev) logger.debug(`[DB] ${msg}`, meta)
  },
  error: (msg: string, meta?: Record<string, unknown>) => logger.error(`[DB ERROR] ${msg}`, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => logger.warn(`[DB WARN] ${msg}`, meta),
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || '',
  port: parseInt(process.env.DB_PORT || '3306', 10),
  user: process.env.DB_USER || '',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || '',
  waitForConnections: true,
  connectionLimit: 20,
  queueLimit: POOL_QUEUE_LIMIT,
  charset: 'utf8mb4',
  connectTimeout: 10000,
  // mysql2 3.26+ 默认禁止「非 TLS 连接自动获取服务器 RSA 公钥」，
  // caching_sha2_password 首次（服务端缓存未命中）认证会直接失败；
  // 生产 RDS 未启用 TLS，这里显式打开以保持升级前的连接行为。
  allowPublicKeyRetrieval: true,
  // P3-3：显式约定 DATETIME 与 JS Date 的换算时区为 +08:00。
  // 注意：该选项只影响 JS Date 换算，不改变 MySQL 会话时区；
  // 会话时区由下方 pool.on('connection') 中的 SET SESSION 显式固定。
  timezone: '+08:00',
})

// 每个新建物理连接都显式固定会话时区：
// - 不依赖 RDS 参数组 / 实例系统时区；
// - 注意 mysql2/promise 的 'connection' 事件转发的是底层回调式连接，
//   必须用回调式 query（直接 await / .catch 会触发 mysql2 的 thenable 告警并抛错）；
// - SET 语句会先于该连接上的业务查询入队执行；
// - 失败时记录错误，由启动校验和 /health 暴露，避免静默带病运行。
pool.pool.on('connection', connection => {
  applySessionTimeZone(connection, error => {
    dbLogger.error('显式固定数据库会话时区失败', {
      target: DB_TIME_ZONE,
      error: getErrorMessage(error),
    })
  })
})

/**
 * 读取当前连接的会话时区与服务器对照信息（只读）。
 * 这里的连接来自连接池，因此同时验证了 pool.on('connection') 是否生效。
 */
export async function getSessionTimezoneDiagnostics(): Promise<TimezoneDiagnostics> {
  const connection = await pool.getConnection()
  try {
    const [rows] = await connection.query({
      sql: TIMEZONE_DIAGNOSTIC_SQL,
      timeout: TIMEZONE_CHECK_TIMEOUT_MS,
    })
    const row = (rows as TimezoneRow[])[0]
    if (!row) {
      throw new Error('时区诊断查询返回空结果')
    }
    return buildTimezoneDiagnostics(row)
  } finally {
    connection.release()
  }
}

export async function query(sql: string, params?: unknown[]): Promise<unknown> {
  const startTime = Date.now()
  try {
    // M19：用 mysql2 的查询级 timeout，超时即销毁连接并释放回池
    const [rows] = await pool.query({ sql, values: params ?? [], timeout: QUERY_TIMEOUT_MS })
    const duration = Date.now() - startTime
    dbLogger.info(`Query completed in ${duration}ms`, { sql: sql.substring(0, 100) })
    if (!isDev && duration >= SLOW_QUERY_THRESHOLD) {
      dbLogger.warn(`Slow query: ${duration}ms`, { sql: sql.substring(0, 200) })
    }
    return rows
  } catch (error) {
    const duration = Date.now() - startTime
    // M18：错误日志只记录 SQL 摘要与参数个数，避免手机号/资金号/密码哈希等落盘
    dbLogger.error(`Query failed after ${duration}ms`, {
      sql: sql.substring(0, 100),
      paramCount: params?.length ?? 0,
      error: getErrorMessage(error),
    })
    throw error
  }
}

// 泛型行查询：调用方通过类型参数声明期望的行结构；
// 未声明时返回 unknown，消费处需自行收窄（truthy 判断可直接用）
export async function queryOne<T = unknown>(sql: string, params?: unknown[]): Promise<T | null> {
  const startTime = Date.now()
  try {
    const [rows] = await pool.query({ sql, values: params ?? [], timeout: QUERY_TIMEOUT_MS })
    const duration = Date.now() - startTime
    dbLogger.info(`QueryOne completed in ${duration}ms`, { sql: sql.substring(0, 100) })
    if (!isDev && duration >= SLOW_QUERY_THRESHOLD) {
      dbLogger.warn(`Slow query (queryOne): ${duration}ms`, { sql: sql.substring(0, 200) })
    }
    return ((rows as RowDataPacket[])[0] as unknown as T) || null
  } catch (error) {
    const duration = Date.now() - startTime
    dbLogger.error(`QueryOne failed after ${duration}ms`, {
      sql: sql.substring(0, 100),
      paramCount: params?.length ?? 0,
      error: getErrorMessage(error),
    })
    throw error
  }
}

export async function withTransaction<T>(fn: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const result = await fn(conn)
    await conn.commit()
    return result
  } catch (error) {
    // 回滚自身失败不得掩盖业务原始错误（排障需要真实原因），只记录后照常抛出
    try {
      await conn.rollback()
    } catch (rollbackError) {
      dbLogger.error('事务回滚失败（原始错误将照常抛出）', { error: getErrorMessage(rollbackError) })
    }
    throw error
  } finally {
    conn.release()
  }
}

export default pool
