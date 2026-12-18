/**
 * 渠道/团队/订单删除前的关联业务数据校验
 *
 * 「有效业务数据」口径（与各业务读取路径保持一致）：
 * - 订单：orders.deleted = 0 且 status <> 'merged'（软删除单、合并去重单不算）
 * - 佣金：commissions 任意记录（资金凭证，一律视为有效）
 * - 结算：settlement_batches 中非 canceled 的批次；settlement_items 中 active = 1 的明细
 * - 产品：products 任意记录（草稿/已上架/已下架均为渠道资产）
 * 登录/临时数据不计入：employees（团队子账号）、cart（购物车）、operation_logs（审计日志）
 */
import { query } from '../db.js'
import { formatDeletionBlockers, type DeletionBlocker } from '@promo/shared'
import type { OrderRow } from '../data-memory.js'

export type { DeletionBlocker }

interface CountRow {
  ownerId: string | null
  count: number | string
}

/** 按归属 ID 分组统计关联记录数 */
const countByOwner = async (
  sql: (placeholders: string) => string,
  ownerIds: string[],
): Promise<Map<string, number>> => {
  const result = new Map<string, number>()
  if (ownerIds.length === 0) return result

  const placeholders = ownerIds.map(() => '?').join(', ')
  const rows = (await query(sql(placeholders), ownerIds)) as CountRow[]
  for (const row of rows) {
    if (!row?.ownerId) continue
    result.set(String(row.ownerId), Number(row.count) || 0)
  }
  return result
}

const appendBlockers = (
  target: Map<string, DeletionBlocker[]>,
  label: string,
  counts: Map<string, number>,
): void => {
  counts.forEach((count, ownerId) => {
    if (count <= 0) return
    const list = target.get(ownerId) || []
    list.push({ label, count })
    target.set(ownerId, list)
  })
}

/**
 * 渠道（manager）的关联业务数据：有效订单、佣金、未撤销结算批次、渠道产品
 */
export async function getManagerDeletionBlockers(
  managerIds: string[],
): Promise<Map<string, DeletionBlocker[]>> {
  const [orders, commissions, settlements, products] = await Promise.all([
    countByOwner(
      ids => `SELECT managerId AS ownerId, COUNT(1) AS count FROM orders
        WHERE managerId IN (${ids}) AND deleted = 0 AND status <> 'merged'
        GROUP BY managerId`,
      managerIds,
    ),
    countByOwner(
      ids => `SELECT managerId AS ownerId, COUNT(1) AS count FROM commissions
        WHERE managerId IN (${ids}) GROUP BY managerId`,
      managerIds,
    ),
    countByOwner(
      ids => `SELECT managerId AS ownerId, COUNT(1) AS count FROM settlement_batches
        WHERE managerId IN (${ids}) AND status <> 'canceled'
        GROUP BY managerId`,
      managerIds,
    ),
    countByOwner(
      ids => `SELECT managerId AS ownerId, COUNT(1) AS count FROM products
        WHERE managerId IN (${ids}) GROUP BY managerId`,
      managerIds,
    ),
  ])

  const blockers = new Map<string, DeletionBlocker[]>()
  appendBlockers(blockers, '有效订单', orders)
  appendBlockers(blockers, '佣金记录', commissions)
  appendBlockers(blockers, '结算批次', settlements)
  appendBlockers(blockers, '渠道产品', products)
  return blockers
}

/**
 * 团队（users）的关联业务数据：有效订单、佣金、有效的结算明细
 */
export async function getUserDeletionBlockers(
  userIds: string[],
): Promise<Map<string, DeletionBlocker[]>> {
  const [orders, commissions, settlementItems] = await Promise.all([
    countByOwner(
      ids => `SELECT userId AS ownerId, COUNT(1) AS count FROM orders
        WHERE userId IN (${ids}) AND deleted = 0 AND status <> 'merged'
        GROUP BY userId`,
      userIds,
    ),
    countByOwner(
      ids => `SELECT userId AS ownerId, COUNT(1) AS count FROM commissions
        WHERE userId IN (${ids}) GROUP BY userId`,
      userIds,
    ),
    countByOwner(
      ids => `SELECT userId AS ownerId, COUNT(1) AS count FROM settlement_items
        WHERE userId IN (${ids}) AND active = 1
        GROUP BY userId`,
      userIds,
    ),
  ])

  const blockers = new Map<string, DeletionBlocker[]>()
  appendBlockers(blockers, '有效订单', orders)
  appendBlockers(blockers, '佣金记录', commissions)
  appendBlockers(blockers, '结算明细', settlementItems)
  return blockers
}

// ============ 订单删除前置口径（用户端软删除/永久删除与后台删单共用） ============

/** 已进入资金流程的订单状态：审核合格、待发放、已结算 */
const FINANCIAL_ORDER_STATUSES = new Set(['approved', 'pending_payment', 'settled'])

/**
 * 删单与永久删除前必须确认订单没有任何审核与资金痕迹。
 * 佣金快照不在此列：它与订单同事务写入（见 createOrder），每张新单必然带一条，
 * 计入会让回收站永远清不空；物理删除时随订单一并销毁。
 * 表名与文案均来自本文件常量，不接受外部输入。
 */
export const ORDER_FINANCIAL_REFERENCES: ReadonlyArray<{ table: string; label: string }> = [
  { table: 'settlement_items', label: '结算明细' },
  { table: 'commission_settlements', label: '佣金结算' },
  { table: 'commission_settlement_operations', label: '佣金结算操作' },
  { table: 'commission_settlement_vouchers', label: '佣金结算凭证' },
  { table: 'commissions', label: '佣金记录' },
  { table: 'daily_order_receipts', label: '收单记录' },
  { table: 'order_refunds', label: '退款记录' },
  { table: 'prepay_refund_tasks', label: '预付退款任务' },
  { table: 'team_tail_settlement_items', label: '团队尾款明细' },
]

interface OrderReferenceCountRow {
  orderId: string
  label: string
  count: number | string
}

/** 按订单聚合结算/佣金域引用：一条 UNION ALL 取回全部表命中，避免逐表往返 */
const countOrderReferences = async (
  orderIds: string[],
): Promise<Map<string, DeletionBlocker[]>> => {
  const blockers = new Map<string, DeletionBlocker[]>()
  if (orderIds.length === 0) return blockers

  const placeholders = orderIds.map(() => '?').join(', ')
  const sql = ORDER_FINANCIAL_REFERENCES.map(({ table, label }) =>
    `SELECT orderId, '${label}' AS label, COUNT(1) AS count FROM ${table} WHERE orderId IN (${placeholders}) GROUP BY orderId`,
  ).join(' UNION ALL ')
  const rows = (await query(
    sql,
    ORDER_FINANCIAL_REFERENCES.flatMap(() => orderIds),
  )) as OrderReferenceCountRow[]

  for (const row of rows) {
    const count = Number(row?.count) || 0
    if (!row?.orderId || count <= 0) continue
    const list = blockers.get(row.orderId) || []
    list.push({ label: row.label, count })
    blockers.set(row.orderId, list)
  }
  return blockers
}

/**
 * 订单进度判定所需的最小字段集：删单守卫与交单撤销共用同一口径，
 * 调用方可以只查这几列（不必取整行）就完成判定。
 */
export type OrderProgressFacts = Pick<OrderRow, 'id' | 'status'> & {
  // 数据库原始行为 NULL，内存行为 undefined，判定只看「有值即视为已发生」
  reviewedAt?: string | null
  rejectReason?: string | null
  settledAt?: string | null
  addedToPaymentAt?: string | null
  payoutBatchId?: string | null
}

/**
 * 订单自身的进度痕迹：审核合格、审核驳回、进入发放与结算。
 * 状态被回退时 reviewedAt/rejectReason 仍留在订单行上，据此兜住「曾经过审核」的订单。
 * 状态类阻断没有条数概念，count 记 0。
 */
export function getOrderProgressBlockers(order: OrderProgressFacts): DeletionBlocker[] {
  if (FINANCIAL_ORDER_STATUSES.has(order.status) || order.settledAt || order.addedToPaymentAt || order.payoutBatchId) {
    return [{ label: '已进入结算流程', count: 0 }]
  }
  if (order.status === 'rejected') return [{ label: '已审核驳回', count: 0 }]
  if (order.status === 'merged') return [{ label: '已作为重复单并入主记录', count: 0 }]
  if (order.reviewedAt || order.rejectReason) return [{ label: '已有审核记录', count: 0 }]
  return []
}

/** 订单不可删除原因清单：进度痕迹 + 结算/佣金域引用，空数组即可删除 */
export async function getOrderDeletionBlockers(
  orders: readonly OrderProgressFacts[],
): Promise<Map<string, DeletionBlocker[]>> {
  const blockers = new Map<string, DeletionBlocker[]>(
    orders.map(order => [order.id, getOrderProgressBlockers(order)]),
  )
  // 进度痕迹已足够拦截的订单不再统计引用，省掉一轮无效查询
  const openIds = orders
    .filter(order => (blockers.get(order.id)?.length ?? 0) === 0)
    .map(order => order.id)
  const references = await countOrderReferences(openIds)
  for (const [orderId, hits] of references) {
    blockers.set(orderId, [...(blockers.get(orderId) ?? []), ...hits])
  }
  return blockers
}

/**
 * 生成可读的拒绝原因，例如：渠道「华南二区」存在 5 条关联业务数据（有效订单 3 条、佣金记录 2 条），不允许删除；只能通过启用/禁用来管理
 * blockedTail 供「操作只是停用账号」的场景替换后半句，避免把停用说成删除；判定逻辑与调用时机不受影响。
 */
export function formatDeletionBlockedMessage(
  entityLabel: string,
  name: string,
  blockers: DeletionBlocker[],
  blockedTail = '不允许删除；只能通过启用/禁用来管理',
): string {
  const total = blockers.reduce((sum, blocker) => sum + blocker.count, 0)
  return `${entityLabel}「${name || '--'}」存在 ${total} 条关联业务数据（${formatDeletionBlockers(blockers)}），${blockedTail}`
}
