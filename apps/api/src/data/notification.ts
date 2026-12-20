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

/** 批次类型：预付打款批次 / 结算批次 / 系统提示（无批次） */
export type NotificationBatchType = 'prepay' | 'settlement' | 'system'

/** 可写入的通知内容（id / createdAt 由数据库生成） */
export interface CreateNotificationInput {
  userId: string
  type: NotificationType
  title: string
  content: string
  /** 批次类型：预付款写 prepay、尾款写 settlement、系统提示写 system */
  batchType?: NotificationBatchType | null
  /** 批次号：预付款 PAY... / 尾款 ST... / 系统提示 null */
  batchNo?: string | null
  /** 该条通知对应的资金金额（分）；系统提示为 null */
  amountCents?: number | null
}

/** 对外返回的通知视图（时间统一转 ISO 8601 瞬时字符串） */
export interface NotificationView {
  id: string
  type: NotificationType
  title: string
  content: string
  isRead: boolean
  createdAt: string
  batchType: NotificationBatchType | null
  batchNo: string | null
  amountCents: number | null
}

/** 按批次聚合后的一组通知 */
export interface NotificationBatchView {
  batchType: NotificationBatchType
  batchNo: string
  count: number
  unreadCount: number
  amountCents: number
  latestAt: string
  /** 整批是否已对账；系统通知不参与对账，固定为 true（前端也不展示对账标识） */
  reconciled: boolean
  list: NotificationView[]
}

/** 对账动作的结果（幂等：无可对账批次时全部为 0） */
export interface NotificationReconcileResult {
  /** 本次确认的批次数 */
  reconciledBatches: number
  /** 本次确认的条数 */
  reconciledRows: number
  /** 本次确认的批次号（日志与提示用） */
  batchNos: string[]
}

interface NotificationRow {
  id?: string
  type?: string
  title?: string
  content?: string
  isRead?: unknown
  createdAt?: unknown
  batchType?: string | null
  batchNo?: string | null
  amountCents?: number | string | null
}

interface NotificationBatchRow {
  batchType?: string | null
  batchNo?: string | null
  count?: number | string
  unreadCount?: number | string
  unreconciledCount?: number | string
  amountCents?: number | string | null
  latestAt?: unknown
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

/** 批次类型：新数据直接读取；历史未回填时按通知类型兜底，保证分组稳定 */
function toBatchType(value: unknown, type: NotificationType): NotificationBatchType {
  if (value === 'prepay' || value === 'settlement' || value === 'system') return value
  if (type === 'settlement') return 'settlement'
  if (type === 'system') return 'system'
  return 'prepay'
}

function isReadFlag(value: unknown): boolean {
  return value === true || Number(value) === 1
}

function toAmountCents(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : null
}

function toNotificationView(row: NotificationRow): NotificationView {
  const type = toNotificationType(row.type)
  return {
    id: String(row.id || ''),
    type,
    title: String(row.title || ''),
    content: String(row.content || ''),
    isRead: isReadFlag(row.isRead),
    createdAt: beijingWallClockToIso(row.createdAt as string | Date | null | undefined),
    batchType: toBatchType(row.batchType, type),
    batchNo: row.batchNo ? String(row.batchNo) : null,
    amountCents: toAmountCents(row.amountCents),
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
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, 0, ?, ?, ?, NOW())').join(', ')
    const values: unknown[] = []
    for (const row of chunk) {
      values.push(
        `ntf_${randomUUID()}`,
        row.userId,
        row.type,
        row.title.slice(0, 200),
        row.content.slice(0, 1000),
        row.batchNo ? row.batchNo.slice(0, 64) : null,
        row.batchType ? row.batchType.slice(0, 16) : null,
        Number.isFinite(Number(row.amountCents)) ? Number(row.amountCents) : null
      )
    }
    await query(
      `INSERT INTO notifications (id, userId, type, title, content, isRead, batchNo, batchType, amountCents, createdAt)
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
      `SELECT id, type, title, content, isRead, createdAt, batchType, batchNo, amountCents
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

/** 分组用的批次类型表达式：历史未回填 batchType 时按通知类型兜底 */
const BATCH_TYPE_EXPR = `COALESCE(NULLIF(batchType, ''),
  CASE type WHEN 'settlement' THEN 'settlement' WHEN 'system' THEN 'system' ELSE 'prepay' END)`

/** 参与对账的批次类型：系统通知（其他通知）不参与 */
const RECONCILABLE_TYPES = ['prepay', 'settlement'] as const

/**
 * 未对账批次数（底部角标数据源）。
 *
 * 口径：
 * - 只统计预付批次（prepay）与结算批次（settlement），系统通知不参与；
 * - 同一批次（batchType + batchNo）内多条只算 1 个批次；
 * - 无批次（batchNo 为 NULL/空串）的未对账折叠为 1 个虚拟批次 '__NO_BATCH__'，
 *   不按条数累加；
 * - 对账状态与已读状态完全独立：isRead 不影响角标。
 * 命中 (userId, reconciledAt) 索引，只扫本人未对账行。
 */
export async function countUnreconciledNotificationBatches(userId: string): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(DISTINCT CONCAT(${BATCH_TYPE_EXPR}, ':',
              CASE WHEN batchNo IS NULL OR batchNo = '' THEN '__NO_BATCH__' ELSE batchNo END)) AS count
       FROM notifications
      WHERE userId = ? AND reconciledAt IS NULL
        AND ${BATCH_TYPE_EXPR} IN ('prepay', 'settlement')`,
    [userId]
  )
  return Number(row?.count) || 0
}

/**
 * 一键对账 / 单批次对账。
 *
 * - 只处理本人数据（UPDATE 条件带 userId），跨用户无法确认他人批次；
 * - 只确认未对账行（reconciledAt IS NULL），重复确认返回 0，天然幂等；
 * - 不触碰 isRead：已对账但未读的明细仍然保持未读状态；
 * - 可只对某一批次（batchNo）对账，不传则确认该类型下全部未对账批次。
 */
export async function reconcileNotificationBatches(
  userId: string,
  options: { batchType: (typeof RECONCILABLE_TYPES)[number]; batchNo?: string },
  operator: string
): Promise<NotificationReconcileResult> {
  const batchFilter = options.batchNo ? " AND COALESCE(batchNo, '') = ?" : ''
  const batchFilterParams = options.batchNo ? [options.batchNo] : []

  // 先取命中批次：既用于日志/提示，也用于判断是否真的需要更新
  const rows = (await query(
    `SELECT DISTINCT COALESCE(batchNo, '') AS batchNo
       FROM notifications
      WHERE userId = ? AND reconciledAt IS NULL
        AND ${BATCH_TYPE_EXPR} = ?${batchFilter}`,
    [userId, options.batchType, ...batchFilterParams]
  )) as Array<{ batchNo?: string | null }>
  const batchNos = rows.map((row) => String(row.batchNo || ''))
  if (batchNos.length === 0) {
    return { reconciledBatches: 0, reconciledRows: 0, batchNos: [] }
  }

  const result = (await query(
    `UPDATE notifications
        SET reconciledAt = NOW(), reconciledBy = ?
      WHERE userId = ? AND reconciledAt IS NULL
        AND ${BATCH_TYPE_EXPR} = ?${batchFilter}`,
    [operator.slice(0, 100), userId, options.batchType, ...batchFilterParams]
  )) as { affectedRows?: number }
  const reconciledRows = Number(result?.affectedRows) || 0
  // 并发重复提交时第二次更新 0 行，按未确认处理，避免误报批次数
  if (reconciledRows === 0) {
    return { reconciledBatches: 0, reconciledRows: 0, batchNos: [] }
  }
  return { reconciledBatches: batchNos.length, reconciledRows, batchNos }
}

/** 当前用户的通知批次分组（时间倒序，按批次分页） */
export async function readNotificationBatchGroups(
  userId: string,
  options: { limit: number; offset: number; batchType?: NotificationBatchType }
): Promise<{ list: NotificationBatchView[]; total: number }> {
  const typeFilter = options.batchType ? ` AND ${BATCH_TYPE_EXPR} = ?` : ''
  const filterParams = options.batchType ? [options.batchType] : []

  const [rows, totalRow] = await Promise.all([
    query(
      `SELECT ${BATCH_TYPE_EXPR} AS batchType,
              COALESCE(batchNo, '') AS batchNo,
              COUNT(1) AS count,
              SUM(CASE WHEN isRead = 0 THEN 1 ELSE 0 END) AS unreadCount,
              SUM(CASE WHEN reconciledAt IS NULL THEN 1 ELSE 0 END) AS unreconciledCount,
              COALESCE(SUM(amountCents), 0) AS amountCents,
              MAX(createdAt) AS latestAt
         FROM notifications
        WHERE userId = ?${typeFilter}
        GROUP BY ${BATCH_TYPE_EXPR}, COALESCE(batchNo, '')
        ORDER BY MAX(createdAt) DESC, MAX(id) DESC
        LIMIT ? OFFSET ?`,
      [userId, ...filterParams, options.limit, options.offset]
    ) as Promise<NotificationBatchRow[]>,
    queryOne<{ count: number | string }>(
      `SELECT COUNT(1) AS count FROM (
         SELECT 1 FROM notifications
          WHERE userId = ?${typeFilter}
          GROUP BY ${BATCH_TYPE_EXPR}, COALESCE(batchNo, '')
       ) grouped`,
      [userId, ...filterParams]
    ),
  ])

  const list: NotificationBatchView[] = rows.map((row) => {
    const batchType = toBatchType(row.batchType, 'prepayment')
    return {
      batchType,
      batchNo: String(row.batchNo || ''),
      count: Number(row.count) || 0,
      unreadCount: Number(row.unreadCount) || 0,
      amountCents: Number(row.amountCents) || 0,
      latestAt: beijingWallClockToIso(row.latestAt as string | Date | null | undefined),
      // 系统通知不参与对账：不显示「未对账」，也不影响角标
      reconciled: batchType === 'system' ? true : (Number(row.unreconciledCount) || 0) === 0,
      list: [],
    }
  })

  if (list.length > 0) {
    const conditions = list
      .map(() => `(${BATCH_TYPE_EXPR} = ? AND COALESCE(batchNo, '') = ?)`)
      .join(' OR ')
    const params: unknown[] = [userId]
    for (const batch of list) {
      params.push(batch.batchType, batch.batchNo)
    }
    const items = (await query(
      `SELECT id, type, title, content, isRead, createdAt, batchType, batchNo, amountCents
         FROM notifications
        WHERE userId = ? AND (${conditions})
        ORDER BY createdAt DESC, id DESC`,
      params
    )) as NotificationRow[]

    const byKey = new Map<string, NotificationView[]>()
    for (const item of items) {
      const view = toNotificationView(item)
      const key = `${view.batchType}|${view.batchNo || ''}`
      if (!byKey.has(key)) byKey.set(key, [])
      byKey.get(key)?.push(view)
    }
    for (const batch of list) {
      batch.list = byKey.get(`${batch.batchType}|${batch.batchNo}`) || []
    }
  }

  return { list, total: Number(totalRow?.count) || 0 }
}

/**
 * 批量标记本人通知已读。
 * UPDATE 条件带 userId，且只改未读行；返回实际更新条数。
 */
export async function markNotificationsRead(userId: string, ids: string[]): Promise<number> {
  const valid = Array.from(new Set(ids.filter(Boolean)))
  if (valid.length === 0) return 0
  const placeholders = valid.map(() => '?').join(', ')
  const result = (await query(
    `UPDATE notifications SET isRead = 1
      WHERE userId = ? AND id IN (${placeholders}) AND isRead = 0`,
    [userId, ...valid]
  )) as { affectedRows?: number }
  return Number(result?.affectedRows) || 0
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
