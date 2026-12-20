/**
 * 站内通知数据访问层（资金状态变更通知）。
 *
 * 只做 SQL，不含业务文案与触发时机；写入方统一走 services/NotificationService。
 * 查询一律带 userId 条件，命中 (userId, createdAt) / (userId, isRead) 索引。
 */
import { randomUUID } from 'node:crypto'
import { query, queryOne } from '../db.js'
import { beijingWallClockToIso } from './utils.js'

/** 通知类型：预付（打预付款）/ 结算（打结算款 = 尾款）/ 系统提示（如历史补记汇总） */
export type NotificationType = 'prepayment' | 'settlement' | 'system'

/** 可写入的通知内容（id / createdAt 由数据库生成） */
export interface CreateNotificationInput {
  userId: string
  type: NotificationType
  title: string
  content: string
  /** 订单所属结算批次号；无批次（历史线下结算/未入批）为 null */
  batchNo?: string | null
}

/** 对外返回的通知视图（时间统一转 ISO 8601 瞬时字符串） */
export interface NotificationView {
  id: string
  type: NotificationType
  title: string
  content: string
  isRead: boolean
  createdAt: string
}

interface NotificationRow {
  id?: string
  type?: string
  title?: string
  content?: string
  isRead?: unknown
  createdAt?: unknown
}

interface SettlementNotifyRow {
  settlementId?: string
  orderId?: string
  settleStage?: string
  amountCents?: number | string
  productNameSnapshot?: string
  userId?: string
  userName?: string | null
  userPhone?: string | null
  batchNo?: string | null
}

/** 单条 INSERT 的批量上限：避免 SQL 过长触及 max_allowed_packet */
const INSERT_CHUNK_SIZE = 200

function toNotificationType(value: unknown): NotificationType {
  if (value === 'settlement' || value === 'system') return value
  return 'prepayment'
}

function isReadFlag(value: unknown): boolean {
  return value === true || Number(value) === 1
}

function toNotificationView(row: NotificationRow): NotificationView {
  return {
    id: String(row.id || ''),
    type: toNotificationType(row.type),
    title: String(row.title || ''),
    content: String(row.content || ''),
    isRead: isReadFlag(row.isRead),
    createdAt: beijingWallClockToIso(row.createdAt as string | Date | null | undefined),
  }
}

/** 资金通知的收款目标（结算单维度，打款成功后才读取） */
export interface SettlementNotifyTarget {
  settlementId: string
  orderId: string
  userId: string
  settleStage: 'prepay' | 'tail'
  amountCents: number
  productName: string
  /** 订单客户姓名（通知展示用） */
  userName: string
  /** 订单客户手机号（通知展示前必须脱敏） */
  userPhone: string
  /** 订单所属结算批次号；无批次为空字符串 */
  batchNo: string
}

function toSettlementNotifyTargets(rows: SettlementNotifyRow[]): SettlementNotifyTarget[] {
  return rows
    .filter((row) => row.settlementId && row.userId)
    .map((row) => ({
      settlementId: String(row.settlementId),
      orderId: String(row.orderId || ''),
      userId: String(row.userId),
      settleStage: row.settleStage === 'tail' ? 'tail' : 'prepay',
      amountCents: Number(row.amountCents) || 0,
      productName: String(row.productNameSnapshot || ''),
      userName: String(row.userName || ''),
      userPhone: String(row.userPhone || ''),
      batchNo: String(row.batchNo || ''),
    }))
}

/**
 * 批量写入通知。空数组直接返回 0。
 * 返回实际写入的条数；失败原样抛出，由调用方兜底（不得影响资金主流程）。
 */
export async function insertNotifications(rows: CreateNotificationInput[]): Promise<number> {
  const valid = rows.filter((row) => row.userId)
  if (valid.length === 0) return 0

  let inserted = 0
  for (let start = 0; start < valid.length; start += INSERT_CHUNK_SIZE) {
    const chunk = valid.slice(start, start + INSERT_CHUNK_SIZE)
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, 0, ?, NOW())').join(', ')
    const values: unknown[] = []
    for (const row of chunk) {
      values.push(
        `ntf_${randomUUID()}`,
        row.userId,
        row.type,
        row.title.slice(0, 200),
        row.content.slice(0, 1000),
        row.batchNo ? row.batchNo.slice(0, 64) : null
      )
    }
    await query(
      `INSERT INTO notifications (id, userId, type, title, content, isRead, batchNo, createdAt)
       VALUES ${placeholders}`,
      values
    )
    inserted += chunk.length
  }
  return inserted
}

/** 当前用户的通知列表（时间倒序，DESC 分页走 (userId, createdAt) 索引） */
export async function readNotifications(
  userId: string,
  options: { limit: number; offset: number }
): Promise<{ list: NotificationView[]; total: number }> {
  const [rows, totalRow] = await Promise.all([
    query(
      `SELECT id, type, title, content, isRead, createdAt
         FROM notifications
        WHERE userId = ?
        ORDER BY createdAt DESC, id DESC
        LIMIT ? OFFSET ?`,
      [userId, options.limit, options.offset]
    ) as Promise<NotificationRow[]>,
    queryOne<{ count: number | string }>(
      'SELECT COUNT(1) AS count FROM notifications WHERE userId = ?',
      [userId]
    ),
  ])
  return {
    list: rows.map(toNotificationView),
    total: Number(totalRow?.count) || 0,
  }
}

/**
 * 未读批次数（底部角标数据源）。
 *
 * 口径：
 * - 同一结算批次内多条未读只算 1 个批次；
 * - 无批次（batchNo 为 NULL/空串）的未读统一折叠为 1 个虚拟批次 '__NO_BATCH__'，
 *   不按条数累加，避免角标随消息条数忽大忽小；
 * - 已读不计入。
 * 命中 (userId, isRead, batchNo) 覆盖索引，只扫本人未读行。
 */
export async function countUnreadNotificationBatches(userId: string): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(DISTINCT COALESCE(NULLIF(batchNo, ''), '__NO_BATCH__')) AS count
       FROM notifications
      WHERE userId = ? AND isRead = 0`,
    [userId]
  )
  return Number(row?.count) || 0
}

/** 读取单条通知的归属与已读状态（不存在 / 不属于本人返回 null） */
export async function readNotificationOwnership(
  userId: string,
  id: string
): Promise<{ id: string; isRead: boolean } | null> {
  const row = await queryOne<{ id?: string; isRead?: unknown }>(
    'SELECT id, isRead FROM notifications WHERE id = ? AND userId = ? LIMIT 1',
    [id, userId]
  )
  if (!row?.id) return null
  return { id: String(row.id), isRead: isReadFlag(row.isRead) }
}

/** 标记已读：条件带 userId，杜绝跨账号改他人通知 */
export async function markNotificationRead(userId: string, id: string): Promise<void> {
  await query('UPDATE notifications SET isRead = 1 WHERE id = ? AND userId = ? AND isRead = 0', [
    id,
    userId,
  ])
}

/**
 * 按结算单读取通知目标：一条结算单对应一个订单收款人。
 * 已删除订单 / 收款人不是真实用户账号（访客单 guest、后台账号 admin_1 等）不产生通知。
 */
export async function readSettlementNotifyTargets(
  settlementIds: string[]
): Promise<SettlementNotifyTarget[]> {
  const ids = Array.from(new Set(settlementIds.filter(Boolean)))
  if (ids.length === 0) return []

  const placeholders = ids.map(() => '?').join(', ')
  const rows = (await query(
    `SELECT s.id AS settlementId, s.orderId, s.settleStage, s.amountCents,
            s.productNameSnapshot, o.userId, o.userName, o.userPhone, b.batchNo
       FROM commission_settlements s
       INNER JOIN orders o ON o.id = s.orderId
       LEFT JOIN settlement_batches b ON b.id = o.payoutBatchId
      WHERE s.id IN (${placeholders})
        AND o.deleted = 0
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = o.userId)`,
    ids
  )) as SettlementNotifyRow[]

  return toSettlementNotifyTargets(rows)
}

/**
 * 团队尾款结算单打款后，逐单读取收款目标。
 * 只读取已回写尾款流水（commissionSettlementId）的明细，金额取实际入账流水金额，
 * 因此 100% 预付并入尾款的订单也能按真实入账阶段与金额通知。
 * 收款人同样只认真实用户账号。
 */
export async function readTeamTailNotifyTargets(
  teamSettlementId: string
): Promise<SettlementNotifyTarget[]> {
  const rows = (await query(
    `SELECT s.id AS settlementId, i.orderId, s.settleStage, s.amountCents,
            s.productNameSnapshot, o.userId, o.userName, o.userPhone, b.batchNo
       FROM team_tail_settlement_items i
       INNER JOIN commission_settlements s ON s.id = i.commissionSettlementId
       INNER JOIN orders o ON o.id = i.orderId
       LEFT JOIN settlement_batches b ON b.id = o.payoutBatchId
      WHERE i.teamSettlementId = ?
        AND i.commissionSettlementId <> ''
        AND o.deleted = 0
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = o.userId)`,
    [teamSettlementId]
  )) as SettlementNotifyRow[]

  return toSettlementNotifyTargets(rows)
}
