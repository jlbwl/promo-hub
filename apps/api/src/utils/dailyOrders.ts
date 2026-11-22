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
import type { CustomerRecord } from '../data/customer.js'
import { PAY_METHOD_LABELS } from './customerImport.js'
import { teamNameKeyOf } from '../services/TeamNameService.js'

/** 无渠道经理归属时的展示名（历史订单可能缺少 managerId） */
export const UNASSIGNED_MANAGER_LABEL = '未归属渠道经理'
/** 无团队归属时的展示名 */
export const UNASSIGNED_TEAM_LABEL = '未归属团队'

/** 团队收款信息（仅预付模式展示，默认脱敏） */
export interface DailyOrderTeamPayment {
  /** 团队主账户 ID，用于按团队查看完整收款信息 */
  teamUserId: string
  /** 收款人名字 */
  contactName: string
  payMethod: string
  payMethodLabel: string
  /** 支付宝账号脱敏值（保留尾号） */
  alipayAccountMasked: string
  /** 备注/卡号脱敏值（保留数字尾号，纯文本备注显示为「已填写」） */
  cardNoMasked: string
  hasAlipayQr: boolean
  hasWechatQr: boolean
}

export interface DailyOrderTeamGroup {
  teamName: string
  /** 团队主账户 ID（取该组订单的 userId），用于查看完整收款信息 */
  teamUserId?: string
  /** 团队收款信息；未建卡或无法关联时为 null */
  payment?: DailyOrderTeamPayment | null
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

/**
 * 支付宝账号脱敏：手机号保留前 3 后 4，邮箱保留域名，普通账号保留尾号。
 * 空值返回空串，由前端展示「未填写」。
 */
export function maskAlipayAccount(value: string): string {
  const text = (value || '').trim()
  if (!text) return ''

  const at = text.indexOf('@')
  if (at > 0) {
    const local = text.slice(0, at)
    const domain = text.slice(at)
    const keep = Math.min(2, local.length)
    return `${local.slice(0, keep)}${'*'.repeat(Math.max(1, local.length - keep))}${domain}`
  }

  if (text.length <= 4) return '*'.repeat(text.length)
  if (text.length <= 7) return `${text.slice(0, 2)}${'*'.repeat(text.length - 4)}${text.slice(-2)}`
  return `${text.slice(0, 3)}${'*'.repeat(text.length - 7)}${text.slice(-4)}`
}

/**
 * 备注/卡号脱敏：保留全部非数字字符与最后 4 位数字，其余数字替换为 *。
 * 没有足够数字（纯文本备注）时只返回「已填写」，避免泄露自由文本内容。
 */
export function maskCardNo(value: string): string {
  const text = (value || '').trim()
  if (!text) return ''

  const chars = [...text]
  const digitIndexes = chars
    .map((char, index) => (/[0-9]/.test(char) ? index : -1))
    .filter((index) => index >= 0)
  if (digitIndexes.length < 5) return '已填写'

  digitIndexes.slice(0, digitIndexes.length - 4).forEach((index) => {
    chars[index] = '*'
  })
  return chars.join('')
}

/** 收款卡 → 每日收单展示用的脱敏摘要 */
export function toTeamPaymentView(card: CustomerRecord): DailyOrderTeamPayment {
  return {
    teamUserId: card.teamUserId || '',
    contactName: card.contactName || '',
    payMethod: card.payMethod || '',
    payMethodLabel:
      (PAY_METHOD_LABELS as Record<string, string>)[card.payMethod || ''] ||
      card.payMethod ||
      '',
    alipayAccountMasked: maskAlipayAccount(card.alipayAccount || ''),
    cardNoMasked: maskCardNo(card.cardNo || ''),
    hasAlipayQr: !!card.alipayQrFileId,
    hasWechatQr: !!card.wechatQrFileId,
  }
}

/**
 * 把团队收款卡聚合到每日收单结果（只改展示字段，不影响任何金额口径）。
 * 匹配优先级：团队成员 ID → 团队名比较键，均未命中则 payment 为 null。
 */
export function attachTeamPaymentInfo(
  result: DailyOrderResult,
  cards: CustomerRecord[]
): DailyOrderResult {
  const byTeamUser = new Map<string, CustomerRecord>()
  const byNameKey = new Map<string, CustomerRecord>()
  for (const card of cards) {
    if (card.teamUserId && !byTeamUser.has(card.teamUserId)) {
      byTeamUser.set(card.teamUserId, card)
    }
    const key = teamNameKeyOf(card.groupName)
    if (key && !byNameKey.has(key)) byNameKey.set(key, card)
  }

  for (const group of result.groups) {
    for (const team of group.teams) {
      const userIds = Array.from(
        new Set(team.orders.map((order) => order.userId).filter(Boolean))
      ) as string[]
      const nameKey = team.teamName === UNASSIGNED_TEAM_LABEL ? '' : teamNameKeyOf(team.teamName)

      let card = userIds.map((id) => byTeamUser.get(id)).find(Boolean)
      if (!card && nameKey) card = byNameKey.get(nameKey)

      team.teamUserId = card?.teamUserId || userIds[0] || ''
      team.payment = card ? toTeamPaymentView(card) : null
    }
  }

  return result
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
