/**
 * 渠道经理站内消息数据访问层。
 *
 * 与用户端 data/notification.ts 同一套分层与命名：只做 SQL，不含业务文案与触发时机；
 * 查询一律带 managerId 条件，命中 (managerId, createdAt) / (managerId, isRead) 索引。
 */
import { randomUUID } from 'node:crypto'
import { query, queryOne } from '../db.js'
import { beijingWallClockToIso } from './utils.js'

/** 消息类型：产品被同链接高价产品替代下架 / 系统提示 */
export type ManagerNotificationType = 'product_offline' | 'system'

/** 可写入的消息内容（id / createdAt 由数据库生成） */
export interface CreateManagerNotificationInput {
  managerId: string
  type: ManagerNotificationType
  title: string
  content: string
}

/** 对外返回的消息视图（时间统一转 ISO 8601 瞬时字符串） */
export interface ManagerNotificationView {
  id: string
  type: ManagerNotificationType
  title: string
  content: string
  isRead: boolean
  createdAt: string
}

interface ManagerNotificationRow {
  id?: string
  type?: string
  title?: string
  content?: string
  isRead?: unknown
  createdAt?: unknown
}

/** 单条 INSERT 的批量上限：避免 SQL 过长触及 max_allowed_packet */
const INSERT_CHUNK_SIZE = 200

function isReadFlag(value: unknown): boolean {
  return value === true || Number(value) === 1
}

function toManagerNotificationType(value: unknown): ManagerNotificationType {
  return value === 'product_offline' ? 'product_offline' : 'system'
}

function toManagerNotificationView(row: ManagerNotificationRow): ManagerNotificationView {
  return {
    id: String(row.id || ''),
    type: toManagerNotificationType(row.type),
    title: String(row.title || ''),
    content: String(row.content || ''),
    isRead: isReadFlag(row.isRead),
    createdAt: beijingWallClockToIso(row.createdAt as string | Date | null | undefined),
  }
}

/**
 * 批量写入渠道经理消息。空数组直接返回 0。
 * 返回实际写入的条数；失败原样抛出，由调用方兜底（不得影响产品上下架主流程）。
 */
export async function insertManagerNotifications(
  rows: CreateManagerNotificationInput[]
): Promise<number> {
  const valid = rows.filter((row) => row.managerId)
  if (valid.length === 0) return 0

  let inserted = 0
  for (let start = 0; start < valid.length; start += INSERT_CHUNK_SIZE) {
    const chunk = valid.slice(start, start + INSERT_CHUNK_SIZE)
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, 0, NOW())').join(', ')
    const values: unknown[] = []
    for (const row of chunk) {
      values.push(
        `mntf_${randomUUID()}`,
        row.managerId,
        row.type,
        row.title.slice(0, 200),
        row.content.slice(0, 1000)
      )
    }
    await query(
      `INSERT INTO manager_notifications (id, managerId, type, title, content, isRead, createdAt)
       VALUES ${placeholders}`,
      values
    )
    inserted += chunk.length
  }
  return inserted
}

/** 当前渠道经理的消息列表（时间倒序，DESC 分页走 (managerId, createdAt) 索引） */
export async function readManagerNotifications(
  managerId: string,
  options: { limit: number; offset: number }
): Promise<{ list: ManagerNotificationView[]; total: number }> {
  const [rows, totalRow] = await Promise.all([
    query(
      `SELECT id, type, title, content, isRead, createdAt
         FROM manager_notifications
        WHERE managerId = ?
        ORDER BY createdAt DESC, id DESC
        LIMIT ? OFFSET ?`,
      [managerId, options.limit, options.offset]
    ) as Promise<ManagerNotificationRow[]>,
    queryOne<{ count: number | string }>(
      'SELECT COUNT(1) AS count FROM manager_notifications WHERE managerId = ?',
      [managerId]
    ),
  ])
  return {
    list: rows.map(toManagerNotificationView),
    total: Number(totalRow?.count) || 0,
  }
}

/** 未读消息数（顶栏角标数据源）：命中 (managerId, isRead) 索引 */
export async function countUnreadManagerNotifications(managerId: string): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    'SELECT COUNT(1) AS count FROM manager_notifications WHERE managerId = ? AND isRead = 0',
    [managerId]
  )
  return Number(row?.count) || 0
}

/**
 * 批量标记本人消息已读。
 * UPDATE 条件带 managerId，且只改未读行；返回实际更新条数。
 */
export async function markManagerNotificationsRead(
  managerId: string,
  ids: string[]
): Promise<number> {
  const valid = Array.from(new Set(ids.filter(Boolean)))
  if (valid.length === 0) return 0
  const placeholders = valid.map(() => '?').join(', ')
  const result = (await query(
    `UPDATE manager_notifications SET isRead = 1
      WHERE managerId = ? AND id IN (${placeholders}) AND isRead = 0`,
    [managerId, ...valid]
  )) as { affectedRows?: number }
  return Number(result?.affectedRows) || 0
}

/** 读取单条消息的归属与已读状态（不存在 / 不属于本人返回 null） */
export async function readManagerNotificationOwnership(
  managerId: string,
  id: string
): Promise<{ id: string; isRead: boolean } | null> {
  const row = await queryOne<{ id?: string; isRead?: unknown }>(
    'SELECT id, isRead FROM manager_notifications WHERE id = ? AND managerId = ? LIMIT 1',
    [id, managerId]
  )
  if (!row?.id) return null
  return { id: String(row.id), isRead: isReadFlag(row.isRead) }
}

/** 标记单条已读：条件带 managerId，杜绝跨账号改他人消息 */
export async function markManagerNotificationRead(managerId: string, id: string): Promise<void> {
  await query(
    'UPDATE manager_notifications SET isRead = 1 WHERE id = ? AND managerId = ? AND isRead = 0',
    [id, managerId]
  )
}
