import { query, queryOne } from '../../db.js'
import type { RowDataPacket } from 'mysql2'
import { invalidPayloadError } from '../errors.js'

/**
 * 事件拉取（promo → growth，由 growth 主动 pull）。
 *
 * 游标语义：
 * - 游标是 event_outbox.seq（BIGINT AUTO_INCREMENT），不是时间戳，避免同秒多条漏读；
 * - upperBound 为"本轮一致快照上界"：首次不传，服务端取 MAX(seq) 并返回；
 *   后续同一轮拉取原样回传，保证不会因为持续写入而永远追不平；
 * - 3 秒安全延迟：自增 seq 按分配顺序而非提交顺序，理论上存在"先提交 101、后提交 100"，
 *   只读 occurredAt <= NOW()-3s 的记录可把在途事务排除在可读范围外；
 * - 未知事件类型跳过但**推进游标**（不能被不识别的类型卡住）。
 */

const KNOWN_TYPES = new Set(['user.registered', 'order.first_approved', 'user.deleted'])

const SAFETY_DELAY_SECONDS = 3
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 500

export interface EventPayloadRow extends RowDataPacket {
  seq: string | number
  eventId: string
  eventType: string
  aggregateId: string
  payload: unknown
  occurredAt: string
}

export interface EventPage {
  events: Array<{
    eventId: string
    seq: string
    type: string
    version: number
    occurredAt: string
    payload: unknown
  }>
  nextCursor: string
  hasMore: boolean
  upperBound: string
}

export interface ReadEventsInput {
  cursor?: unknown
  limit?: unknown
  types?: unknown
  upperBound?: unknown
}

const toPositiveInt = (v: unknown, fallback: number): number => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

export async function readEvents(input: ReadEventsInput): Promise<EventPage> {
  const cursor = toPositiveInt(input.cursor, 0)
  const limit = Math.min(Math.max(toPositiveInt(input.limit, DEFAULT_LIMIT), 1), MAX_LIMIT)

  const typeFilter = asStringArray(input.types).filter((t) => KNOWN_TYPES.has(t))

  let upperBound = toPositiveInt(input.upperBound, 0)
  if (!upperBound) {
    const row = await queryOne<RowDataPacket>('SELECT IFNULL(MAX(seq), 0) AS maxSeq FROM event_outbox')
    upperBound = Number(row?.maxSeq ?? 0)
  } else if (upperBound < cursor) {
    throw invalidPayloadError('upperBound 不能小于 cursor')
  }

  const params: unknown[] = [cursor, upperBound, SAFETY_DELAY_SECONDS]
  let typeSql = ''
  if (typeFilter.length > 0) {
    typeSql = ` AND eventType IN (${typeFilter.map(() => '?').join(',')})`
    params.push(...typeFilter)
  }
  params.push(limit + 1)

  const rows = await query(
    // occurredAt 显式格式化成东八区 ISO：直接返回 DATETIME 会被驱动转成 JS Date，
    // String(Date) 是 "Wed Dec 16 ... GMT+0800" 这种文本，下游按 date-time 解析必然失败
    `SELECT seq, eventId, eventType, aggregateId, payload,
            DATE_FORMAT(occurredAt, '%Y-%m-%dT%H:%i:%s+08:00') AS occurredAt
       FROM event_outbox
      WHERE seq > ? AND seq <= ?
        AND occurredAt <= DATE_SUB(NOW(3), INTERVAL ? SECOND)
        ${typeSql}
      ORDER BY seq ASC
      LIMIT ?`,
    params
  )

  const list = rows as EventPayloadRow[]
  const hasMore = list.length > limit
  const page = hasMore ? list.slice(0, limit) : list
  const nextCursor = page.length > 0 ? String(page[page.length - 1].seq) : String(cursor)

  return {
    events: page.map((row) => ({
      eventId: row.eventId,
      seq: String(row.seq),
      type: row.eventType,
      version: 1,
      occurredAt: String(row.occurredAt),
      payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload,
    })),
    nextCursor,
    hasMore,
    upperBound: String(upperBound),
  }
}

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean)
  return []
}
