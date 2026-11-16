import { query } from '../db.js'

/**
 * 渠道/团队删除前的关联业务数据校验
 *
 * 「有效业务数据」口径（与各业务读取路径保持一致）：
 * - 订单：orders.deleted = 0 且 status <> 'merged'（软删除单、合并去重单不算）
 * - 佣金：commissions 任意记录（资金凭证，一律视为有效）
 * - 结算：settlement_batches 中非 canceled 的批次；settlement_items 中 active = 1 的明细
 * - 产品：products 任意记录（草稿/已上架/已下架均为渠道资产）
 * 登录/临时数据不计入：employees（团队子账号）、cart（购物车）、operation_logs（审计日志）
 */
export interface DeletionBlocker {
  /** 关联数据类别文案 */
  label: string
  /** 关联记录条数 */
  count: number
}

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

/** 生成可读的拒绝原因，例如：渠道「华南二区」存在 5 条关联业务数据（有效订单 3 条、佣金记录 2 条），不允许删除；只能通过启用/禁用来管理 */
export function formatDeletionBlockedMessage(
  entityLabel: string,
  name: string,
  blockers: DeletionBlocker[],
): string {
  const total = blockers.reduce((sum, blocker) => sum + blocker.count, 0)
  const detail = blockers.map(blocker => `${blocker.label} ${blocker.count} 条`).join('、')
  return `${entityLabel}「${name || '--'}」存在 ${total} 条关联业务数据（${detail}），不允许删除；只能通过启用/禁用来管理`
}
