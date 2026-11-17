import { query, queryOne } from '../db.js'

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

export async function readMarkableOrder(orderId: string): Promise<MarkableOrderRow | null> {
  return queryOne<MarkableOrderRow>(
    "SELECT id, productName, userName FROM orders WHERE id = ? AND deleted = 0 AND status <> 'merged' LIMIT 1",
    [orderId]
  )
}

/**
 * 标记已收单：已存在则刷新标记人与时间，便于追溯最后一次操作。
 */
export async function upsertOrderReceipt(
  orderId: string,
  adminId: string,
  adminName: string
): Promise<DailyOrderReceiptRow> {
  await query(
    `INSERT INTO daily_order_receipts (orderId, markedBy, markedByName, markedAt)
     VALUES (?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE markedBy = VALUES(markedBy), markedByName = VALUES(markedByName), markedAt = NOW()`,
    [orderId, adminId, adminName]
  )

  const row = await queryOne<DailyOrderReceiptRow>(
    'SELECT orderId, markedBy, markedByName, markedAt FROM daily_order_receipts WHERE orderId = ? LIMIT 1',
    [orderId]
  )
  return row || { orderId, markedBy: adminId, markedByName: adminName, markedAt: '' }
}

/** 取消标记：无记录时同样视为成功 */
export async function deleteOrderReceipt(orderId: string): Promise<void> {
  await query('DELETE FROM daily_order_receipts WHERE orderId = ?', [orderId])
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
