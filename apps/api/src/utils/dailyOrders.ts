/**
 * 每日收单聚合：按渠道经理 → 团队两级分组，并计算组/团队/当日小计。
 *
 * 口径：
 * - 时间字段：做单时间 orders.createdAt（北京时间自然日，由查询层过滤）
 * - 单数：全部有效订单，已删除、已合并去重记录不进入聚合（由查询层排除）
 * - 推广费 amount：驳回单按 0 计入（保留原口径，仅用于兼容展示）
 * - 应发预付款 prepayAmountCents：仅统计已收单且预付流水仍有效的订单，
 *   即 prepay 状态为 pending / paid；canceled、reversed、offset 均不计入
 */
import type { Manager } from '@promo/shared'
import type { OrderRow } from '../data-memory.js'

/** 无渠道经理归属时的展示名（历史订单可能缺少 managerId） */
export const UNASSIGNED_MANAGER_LABEL = '未归属渠道经理'
/** 无团队归属时的展示名 */
export const UNASSIGNED_TEAM_LABEL = '未归属团队'

export interface DailyOrderTeamGroup {
  teamName: string
  orderCount: number
  /** 原推广费口径，保留用于兼容 */
  amount: number
  /** 已收单数量（只计数，不参与金额统计） */
  receivedCount: number
  /** 应发预付款（分）= 已收单且预付有效的订单预付金额之和 */
  prepayAmountCents: number
  orders: OrderRow[]
}

export interface DailyOrderManagerGroup {
  managerId: string
  managerName: string
  managerTeamName?: string
  orderCount: number
  /** 原推广费口径，保留用于兼容 */
  amount: number
  /** 已收单数量（只计数，不参与金额统计） */
  receivedCount: number
  /** 应发预付款（分） */
  prepayAmountCents: number
  teams: DailyOrderTeamGroup[]
}

export interface DailyOrderResult {
  date: string
  timeField: 'createdAt'
  timeFieldLabel: '做单时间'
  groups: DailyOrderManagerGroup[]
  total: {
    orderCount: number
    amount: number
    receivedCount: number
    /** 应发预付款（分） */
    prepayAmountCents: number
  }
}

/** 展示口径金额：驳回单按 0 计，避免驳回单进入存档合计 */
export function displayOrderAmount(order: Pick<OrderRow, 'status' | 'productPrice'>): number {
  if (order.status === 'rejected') return 0
  return Number(order.productPrice) || 0
}

/** 金额保留两位小数，避免浮点累加出现 0.30000000000000004 */
function roundAmount(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 单笔订单的应发预付金额（分）。
 * 只有已收单、且预付流水处于 pending / paid 时才计入；
 * 作废（canceled）、退款冲正（reversed）、人工抵扣（offset）均视为不可发。
 */
export function payablePrepayCents(order: OrderRow): number {
  if (!order.received) return 0
  const prepay = order.commission?.prepay
  if (!prepay) return 0
  if (prepay.status !== 'pending' && prepay.status !== 'paid') return 0
  return Math.max(0, Number(prepay.amountCents) || 0)
}

export function buildDailyOrderGroups(
  date: string,
  orders: OrderRow[],
  managers: Manager[]
): DailyOrderResult {
  const managerMap = new Map(managers.map((manager) => [manager.id, manager]))

  // managerId → teamName → orders
  const grouped = new Map<string, Map<string, OrderRow[]>>()

  for (const order of orders) {
    const managerKey = order.managerId || ''
    const teamKey = (order.teamName || '').trim() || UNASSIGNED_TEAM_LABEL
    let teamMap = grouped.get(managerKey)
    if (!teamMap) {
      teamMap = new Map()
      grouped.set(managerKey, teamMap)
    }
    const list = teamMap.get(teamKey)
    if (list) {
      list.push(order)
    } else {
      teamMap.set(teamKey, [order])
    }
  }

  const groups: DailyOrderManagerGroup[] = []

  for (const [managerKey, teamMap] of grouped) {
    const manager = managerKey ? managerMap.get(managerKey) : undefined
    const daysTeams: DailyOrderTeamGroup[] = []

    for (const [teamName, teamOrders] of teamMap) {
      // 做单时间升序，便于归档核对当日流水
      const sorted = [...teamOrders].sort((a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      )
      const amount = sorted.reduce((sum, order) => sum + displayOrderAmount(order), 0)
      const prepayAmountCents = sorted.reduce((sum, order) => sum + payablePrepayCents(order), 0)
      daysTeams.push({
        teamName,
        orderCount: sorted.length,
        amount: roundAmount(amount),
        receivedCount: sorted.filter((order) => order.received).length,
        prepayAmountCents,
        orders: sorted,
      })
    }

    daysTeams.sort((a, b) =>
      b.prepayAmountCents - a.prepayAmountCents ||
      b.amount - a.amount ||
      a.teamName.localeCompare(b.teamName, 'zh-CN')
    )

    const orderCount = daysTeams.reduce((sum, team) => sum + team.orderCount, 0)
    const amount = daysTeams.reduce((sum, team) => sum + team.amount, 0)
    const receivedCount = daysTeams.reduce((sum, team) => sum + team.receivedCount, 0)
    const prepayAmountCents = daysTeams.reduce((sum, team) => sum + team.prepayAmountCents, 0)

    groups.push({
      managerId: managerKey,
      managerName: manager?.name || manager?.username || managerKey || UNASSIGNED_MANAGER_LABEL,
      managerTeamName: manager?.teamName || '',
      orderCount,
      amount: roundAmount(amount),
      receivedCount,
      prepayAmountCents,
      teams: daysTeams,
    })
  }

  groups.sort((a, b) =>
    b.prepayAmountCents - a.prepayAmountCents ||
    b.amount - a.amount ||
    a.managerName.localeCompare(b.managerName, 'zh-CN')
  )

  const totalCount = groups.reduce((sum, group) => sum + group.orderCount, 0)
  const totalAmount = groups.reduce((sum, group) => sum + group.amount, 0)
  const totalReceived = groups.reduce((sum, group) => sum + group.receivedCount, 0)
  const totalPrepayCents = groups.reduce((sum, group) => sum + group.prepayAmountCents, 0)

  return {
    date,
    timeField: 'createdAt',
    timeFieldLabel: '做单时间',
    groups,
    total: {
      orderCount: totalCount,
      amount: roundAmount(totalAmount),
      receivedCount: totalReceived,
      prepayAmountCents: totalPrepayCents,
    },
  }
}
