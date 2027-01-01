import { query, queryOne } from '../db.js'
import type { TxConn } from './settlement.js'

/**
 * 每日收单「已收单」标记持久化（daily_order_receipts）。
 * 标记与取消均为订单明细粒度，重复调用结果一致（幂等）。
 */
export interface DailyOrderReceiptRow {
  orderId: string
  markedBy: string
  markedByName: string
  markedAt: string
}

/** 可标记的订单：未删除、未合并去重 */
export interface MarkableOrderRow {
  id: string
  productName?: string | null
  userName?: string | null
}

/**
 * 统一的行读取执行器：非事务走连接池，事务内复用调用方的 conn，
 * 保证「标记已收单」与同批次资金流水在同一事务里提交。
 */
type ReceiptRowExecutor = (sql: string, params: unknown[]) => Promise<DailyOrderReceiptRow[]>

function receiptExecutor(conn?: TxConn): ReceiptRowExecutor {
  if (conn) {
    return async (sql, params) => {
      const [rows] = await conn.query(sql, params)
      return rows as DailyOrderReceiptRow[]
    }
  }
  return async (sql, params) => (await query(sql, params)) as DailyOrderReceiptRow[]
}

export async function readMarkableOrder(orderId: string): Promise<MarkableOrderRow | null> {
  return queryOne<MarkableOrderRow>(
    "SELECT id, productName, userName FROM orders WHERE id = ? AND deleted = 0 AND status <> 'merged' LIMIT 1",
    [orderId]
  )
}

/**
 * 标记已收单：已存在则刷新标记人与时间，便于追溯最后一次操作。
 *
 * 传 conn 时在调用方事务内执行（佣金分阶段结算的「标记已收单」与预付流水必须同事务）。
 */
export async function upsertOrderReceipt(
  orderId: string,
  adminId: string,
  adminName: string,
  conn?: TxConn
): Promise<DailyOrderReceiptRow> {
  const execute = receiptExecutor(conn)
  await execute(
    `INSERT INTO daily_order_receipts (orderId, markedBy, markedByName, markedAt)
     VALUES (?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE markedBy = VALUES(markedBy), markedByName = VALUES(markedByName), markedAt = NOW()`,
    [orderId, adminId, adminName]
  )

  const rows = await execute(
    'SELECT orderId, markedBy, markedByName, markedAt FROM daily_order_receipts WHERE orderId = ? LIMIT 1',
    [orderId]
  )
  return rows[0] || { orderId, markedBy: adminId, markedByName: adminName, markedAt: '' }
}

/**
 * 批量读取订单标记（一条 IN 查询，避免逐条查询造成 N+1）。
 * 仅用户端/管理端在需要展示角标时调用，经理端响应不附带该字段。
 */
export async function readOrderReceiptsByOrderIds(
  orderIds: string[]
): Promise<Map<string, DailyOrderReceiptRow>> {
  const ids = [...new Set(orderIds.filter(Boolean))]
  if (ids.length === 0) return new Map()

  const rows = (await query(
    `SELECT orderId, markedBy, markedByName, markedAt
     FROM daily_order_receipts
     WHERE orderId IN (${ids.map(() => '?').join(',')})`,
    ids
  )) as DailyOrderReceiptRow[]

  return new Map(rows.map((row) => [row.orderId, row]))
}
