/**
 * 产品大厅「我的排单」队列数据访问层。
 *
 * 口径：
 * - 只做 SQL 与事务内排序维护，不含鉴权、团队可见性与文案，这些在 controller；
 * - 一行 = 队列里一个产品，sortOrder 从 0 起连续，仅 pending 行参与编号；
 * - 已完成（done）的产品可以再次加入队列（排到队尾）：唯一索引按 (userId, productId, status)，
 *   同一产品同时最多一条 pending + 一条 done；
 * - pending 数量上限 50（ORDER_QUEUE_LIMIT），达到上限时由调用方给出明确提示；
 * - 产品下架后其队列条目自动移除（下架出口调用 removeQueueItemsByProductId，
 *   读取时再由 pruneUnavailableQueueItems 兜底），移除后剩余条目的序号重新连续；
 * - 所有排序变更（加入取最大值 +1、移出/完成后续前移、批量重排）都在同一个事务内完成，
 *   并在事务开头按 user 维度加锁，避免同一用户并发操作把序号写错位。
 */
import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { query, withTransaction } from '../db.js'
import { readYuan } from '../utils/moneyDualWrite.js'

export type OrderQueueStatus = 'pending' | 'done'

/** 单个用户的 pending 排单数量上限 */
export const ORDER_QUEUE_LIMIT = 50

/** 队列行 + 产品摘要（LEFT JOIN products，产品已删除时产品字段全为 NULL） */
export interface OrderQueueEntryRow {
  id: string
  productId: string
  sortOrder: number
  /** 产品当前状态：空串表示产品行已不存在（同样视为不可用） */
  productStatus: string
  productTitle: string
  productCoverImage: string
  productPrice: number | null
  productPrepayRatio: number | null
}

interface RawQueueRow {
  id: string
  productId: string
  sortOrder: number | string | null
  productStatus: string | null
  productTitle: string | null
  productCoverImage: string | null
  productPrice: number | string | null
  productPriceCents: number | string | null
  productPrepayRatio: number | string | null
}

/** 加入队列结果：duplicate / limit 都是可预期的业务拒绝，不抛 500 */
export type AppendQueueResult =
  | { ok: true; id: string; sortOrder: number }
  | { ok: false; reason: 'duplicate' | 'limit' }

/** 队列行级操作结果 */
export type QueueMutationResult = 'ok' | 'not_found'

/** 重排结果：mismatch = 传入集合与当前 pending 集合不一致（前端视图过期） */
export type QueueReorderResult = 'ok' | 'mismatch'

/** DECIMAL 列在 mysql2 下返回字符串；空值统一为 null */
function readPrepayRatio(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const ratio = Number(value)
  return Number.isFinite(ratio) ? ratio : null
}

function mapRow(row: RawQueueRow): OrderQueueEntryRow {
  return {
    id: String(row.id),
    productId: String(row.productId),
    sortOrder: Number(row.sortOrder) || 0,
    productStatus: row.productStatus ?? '',
    productTitle: row.productTitle ?? '',
    productCoverImage: row.productCoverImage ?? '',
    productPrice: readYuan(row.productPriceCents, row.productPrice),
    productPrepayRatio: readPrepayRatio(row.productPrepayRatio),
  }
}

/** 队列读列：显式列出，避免 SELECT * 把内部列带到接口 */
const QUEUE_SELECT = `q.id, q.productId, q.sortOrder,
       p.status AS productStatus,
       p.title AS productTitle,
       p.coverImage AS productCoverImage,
       p.price AS productPrice,
       p.priceCents AS productPriceCents,
       p.prepayRatio AS productPrepayRatio`

/**
 * 当前用户 pending 队列（按 sortOrder 升序）。
 *
 * 团队可见性不在这里过滤：与收藏列表同一套做法 —— 由 controller 按 productId 批量判定后
 * 决定是否下发产品摘要，保证「队列完整（序号连续）」与「不可见产品不泄露」同时成立。
 */
export async function readPendingQueueEntries(userId: string): Promise<OrderQueueEntryRow[]> {
  const rows = (await query(
    `SELECT ${QUEUE_SELECT}
       FROM order_queue q
       LEFT JOIN products p ON p.id = q.productId
      WHERE q.userId = ? AND q.status = 'pending'
      ORDER BY q.sortOrder ASC, q.createdAt ASC`,
    [userId]
  )) as RawQueueRow[]
  return rows.map(mapRow)
}

/**
 * 按 user 维度加锁：把同一用户的队列写操作串行化。
 *
 * - users 行锁：role=user 的账号在 users 表必然存在（鉴权已校验），拿到排他行锁后，
 *   同一用户的并发加入/移出/完成/重排全部排队执行，最大值 +1 不会算出同一个号；
 * - 队列行锁：覆盖 users 表没有对应行的身份（如 admin），并把锁范围限定在本人队列。
 * 两把锁顺序固定（先 users 后 order_queue），不会与其他队列操作形成死锁环。
 */
async function lockUserQueue(conn: PoolConnection, userId: string): Promise<void> {
  await conn.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId])
  await conn.query('SELECT id FROM order_queue WHERE userId = ? FOR UPDATE', [userId])
}

/** 事务内读取该用户的 pending 队列 id（按 sortOrder 升序） */
async function readPendingIds(conn: PoolConnection, userId: string): Promise<string[]> {
  const [rows] = await conn.query(
    "SELECT id FROM order_queue WHERE userId = ? AND status = 'pending' ORDER BY sortOrder ASC, createdAt ASC FOR UPDATE",
    [userId]
  )
  return (rows as { id: string }[]).map((row) => String(row.id))
}

/**
 * 按传入顺序把 pending 的 sortOrder 重写为 0..n-1（CASE 一次写回，避免逐行 UPDATE）。
 * 调用方需已持有该用户的队列锁。
 */
async function writeSortOrders(
  conn: PoolConnection,
  userId: string,
  ids: string[]
): Promise<void> {
  if (ids.length === 0) return
  const cases = ids.map(() => 'WHEN ? THEN ?').join(' ')
  const params: unknown[] = []
  ids.forEach((id, index) => {
    params.push(id, index)
  })
  await conn.query(
    `UPDATE order_queue SET sortOrder = CASE id ${cases} ELSE sortOrder END, updatedAt = NOW()
      WHERE userId = ? AND status = 'pending'`,
    [...params, userId]
  )
}

/** 把该用户剩余 pending 行的序号压回 0..n-1（删除 / 清理后调用，保证序号连续） */
async function normalizePendingSortOrders(conn: PoolConnection, userId: string): Promise<void> {
  const pendingIds = await readPendingIds(conn, userId)
  await writeSortOrders(conn, userId, pendingIds)
}

/** 后续行整体前移一位：只在同一事务内、同一用户、pending 范围内生效 */
async function shiftFollowingUp(
  conn: PoolConnection,
  userId: string,
  removedSortOrder: number
): Promise<void> {
  await conn.query(
    "UPDATE order_queue SET sortOrder = sortOrder - 1, updatedAt = NOW() WHERE userId = ? AND status = 'pending' AND sortOrder > ?",
    [userId, removedSortOrder]
  )
}

/**
 * 加入队列：sortOrder = 当前 pending 最大值 + 1（已完成的产品重新加入同样排到队尾）。
 * 同一产品已有 pending 条目时返回 duplicate；pending 已达上限时返回 limit。
 */
export async function appendQueueItem(userId: string, productId: string): Promise<AppendQueueResult> {
  try {
    return await appendQueueItemInTransaction(userId, productId)
  } catch (error) {
    // 唯一索引兜底：极端并发下还是可能两个请求同时通过上面的存在性检查，
    // 此时库层拒绝第二次插入，按「已在该队列中」返回，不暴露 500
    if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
      return { ok: false, reason: 'duplicate' }
    }
    throw error
  }
}

async function appendQueueItemInTransaction(
  userId: string,
  productId: string
): Promise<AppendQueueResult> {
  return withTransaction(async (conn) => {
    await lockUserQueue(conn, userId)

    // 只拦「同产品已有 pending」：done 行是历史记录，允许产品重新排队
    const [existingRows] = await conn.query(
      "SELECT id FROM order_queue WHERE userId = ? AND productId = ? AND status = 'pending' LIMIT 1 FOR UPDATE",
      [userId, productId]
    )
    if ((existingRows as { id: string }[]).length > 0) {
      return { ok: false as const, reason: 'duplicate' as const }
    }

    // 上限只按 pending 计数：已完成的行不占名额
    const [countRows] = await conn.query(
      "SELECT COUNT(1) AS count FROM order_queue WHERE userId = ? AND status = 'pending'",
      [userId]
    )
    const pendingCount = Number((countRows as { count?: unknown }[])[0]?.count) || 0
    if (pendingCount >= ORDER_QUEUE_LIMIT) {
      return { ok: false as const, reason: 'limit' as const }
    }

    const [maxRows] = await conn.query(
      "SELECT COALESCE(MAX(sortOrder), -1) AS maxOrder FROM order_queue WHERE userId = ? AND status = 'pending' FOR UPDATE",
      [userId]
    )
    // COALESCE 已把空队列归一成 -1；空值（旧驱动/异常行）同样按「队列为空」处理
    const rawMax = (maxRows as { maxOrder?: unknown }[])[0]?.maxOrder
    const maxOrder = rawMax === null || rawMax === undefined ? -1 : Number(rawMax)
    const sortOrder = (Number.isFinite(maxOrder) ? maxOrder : -1) + 1
    const id = `oq_${randomUUID()}`

    await conn.query(
      "INSERT INTO order_queue (id, userId, productId, sortOrder, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, 'pending', NOW(), NOW())",
      [id, userId, productId, sortOrder]
    )
    return { ok: true as const, id, sortOrder }
  })
}

/** 移出队列：删除本行后，后续 pending 行的 sortOrder 自动减 1 */
export async function removeQueueItem(userId: string, id: string): Promise<QueueMutationResult> {
  return withTransaction(async (conn) => {
    await lockUserQueue(conn, userId)

    const [rows] = await conn.query(
      "SELECT id, sortOrder FROM order_queue WHERE id = ? AND userId = ? AND status = 'pending' LIMIT 1 FOR UPDATE",
      [id, userId]
    )
    const target = (rows as { id: string; sortOrder: number | string }[])[0]
    if (!target) return 'not_found' as const

    const removedSortOrder = Number(target.sortOrder) || 0
    await conn.query('DELETE FROM order_queue WHERE id = ? AND userId = ?', [id, userId])
    await shiftFollowingUp(conn, userId, removedSortOrder)
    return 'ok' as const
  })
}

/**
 * 标记完成：状态转 done，后续 pending 行前移一位（第 2 个自动顶到第 1 位）。
 * 同一产品此前完成过的 done 行先删掉，保证唯一索引 (userId, productId, status) 不被撞上，
 * 同时「历史完成记录」始终只保留最新一条。
 */
export async function completeQueueItem(userId: string, id: string): Promise<QueueMutationResult> {
  return withTransaction(async (conn) => {
    await lockUserQueue(conn, userId)

    const [rows] = await conn.query(
      "SELECT id, productId, sortOrder FROM order_queue WHERE id = ? AND userId = ? AND status = 'pending' LIMIT 1 FOR UPDATE",
      [id, userId]
    )
    const target = (rows as { id: string; productId: string; sortOrder: number | string }[])[0]
    if (!target) return 'not_found' as const

    const doneSortOrder = Number(target.sortOrder) || 0
    await conn.query(
      "DELETE FROM order_queue WHERE userId = ? AND productId = ? AND status = 'done' AND id <> ?",
      [userId, target.productId, id]
    )
    await conn.query(
      "UPDATE order_queue SET status = 'done', updatedAt = NOW() WHERE id = ? AND userId = ?",
      [id, userId]
    )
    await shiftFollowingUp(conn, userId, doneSortOrder)
    return 'ok' as const
  })
}

/**
 * 批量重排：ids 必须与当前 pending 集合完全一致（既不能少、也不能多、不能重复）。
 * 校验放在加锁之后，保证「校验 → 落库」之间没有别的写入插进来。
 */
export async function reorderQueue(userId: string, ids: string[]): Promise<QueueReorderResult> {
  const nextIds = Array.from(new Set(ids))
  return withTransaction(async (conn) => {
    await lockUserQueue(conn, userId)

    const pendingIds = await readPendingIds(conn, userId)
    const pendingSet = new Set(pendingIds)
    if (nextIds.length !== pendingIds.length) return 'mismatch' as const
    if (nextIds.some((id) => !pendingSet.has(id))) return 'mismatch' as const

    await writeSortOrders(conn, userId, nextIds)
    return 'ok' as const
  })
}

/**
 * 下架出口清理：把某个产品从所有用户的 pending 队列里移除，并把受影响用户的序号压回连续。
 *
 * 加锁顺序与其它队列操作一致（先 users 行锁、再 queue 行锁），不会与之形成死锁环。
 * 先非锁定读拿到候选用户，再逐个加锁处理：期间新插入的条目由读取时的
 * pruneUnavailableQueueItems 兜底清除。
 */
export async function removeQueueItemsByProductId(productId: string): Promise<number> {
  if (!productId) return 0
  return withTransaction(async (conn) => {
    const [rows] = await conn.query(
      "SELECT DISTINCT userId FROM order_queue WHERE productId = ? AND status = 'pending'",
      [productId]
    )
    const userIds = (rows as { userId: string }[]).map((row) => String(row.userId))
    let removed = 0
    for (const userId of userIds) {
      await lockUserQueue(conn, userId)
      const [result] = await conn.query(
        "DELETE FROM order_queue WHERE userId = ? AND productId = ? AND status = 'pending'",
        [userId, productId]
      )
      const affected = Number((result as { affectedRows?: unknown })?.affectedRows) || 0
      if (affected > 0) {
        removed += affected
        await normalizePendingSortOrders(conn, userId)
      }
    }
    return removed
  })
}

/**
 * 读取时兜底清理：把「产品已不存在 / 已下架」的 pending 条目删掉，并把剩余序号压回连续。
 * 返回清理掉的条数（0 表示队列本就干净）。
 */
export async function pruneUnavailableQueueItems(userId: string): Promise<number> {
  return withTransaction(async (conn) => {
    await lockUserQueue(conn, userId)
    const [result] = await conn.query(
      `DELETE q FROM order_queue q
         LEFT JOIN products p ON p.id = q.productId
        WHERE q.userId = ? AND q.status = 'pending'
          AND (p.id IS NULL OR p.status <> 'published')`,
      [userId]
    )
    const removed = Number((result as { affectedRows?: unknown })?.affectedRows) || 0
    if (removed > 0) {
      await normalizePendingSortOrders(conn, userId)
    }
    return removed
  })
}
