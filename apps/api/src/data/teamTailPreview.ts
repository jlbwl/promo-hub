import { query } from '../db.js'
import { beijingWallClockToIso } from './utils.js'
import { deriveStageState, type CommissionStageState } from './commissionSettlement.js'
import type { SettlementBatchRow } from './settlement.js'

/**
 * 团队尾款预览（P0）：只读聚合，不落库、不生成结算单、不改订单或资金状态。
 *
 * 口径（与方案一致）：
 * - 成员：settlement_items(batchId = ? AND active = 1)；
 * - 合格单尾款：commission_snapshots.tailAmountCents，且 orders.completedAt 非空；
 * - 预付未打款：审核合格但预付从未实际打款的订单（无流水 / 待打款 / 已作废），
 *   快照预付金额并入尾款一并结算，即本次活动应结尾款 = 快照尾款 + 未打款预付；
 *   已打款、已冲正、已抵扣的预付不并入，避免重复付款或与退款/抵扣流水冲突；
 * - 已付尾款：commission_settlements(settleStage = 'tail') 且最新状态为 paid；
 * - 驳回单扣减：max(已付预付 + 已付尾款 − 退款/冲正 − 抵扣回收, 0)；
 *   退款优先，无退款记录时才用冲正金额，避免双扣（与 platformReceipt 口径一致）；
 * - 批次成员释放（orders.payoutBatchId 与当前批次不一致）与缺少快照的订单不计金额，标记异常。
 *
 * 留痕：prepayStatus / prepayRolledIntoTailCents 明确指出「这是一笔 0 预付订单」，
 * 与「快照漏算预付」区分开，保证 预付 + 尾款 = 订单金额。
 */

export type TeamTailPreviewKind = 'qualified' | 'rejected' | 'pending' | 'exception'

export interface TeamTailPreviewMemberRow {
  orderId: string
  managerId: string | null
  teamName: string | null
  orderStatus: string
  completedAt: string | Date | null
  payoutBatchId: string | null
  deleted: number | boolean | null
  productName: string | null
  optionLabel: string | null
  /** 快照 ID；为空表示该订单没有佣金快照 */
  snapshotId: string | null
  /** 快照预付金额（下单时固化，0 表示产品本就不预付） */
  snapshotPrepayCents: number | string | null
  snapshotTailCents: number | string | null
}

export interface TeamTailPreviewSettlementRow {
  id: string
  orderId: string
  settleStage: string
  amountCents: number | string
  direction: number | string
  offsetOrderId: string
}

export interface TeamTailPreviewActionRow {
  settlementId: string
  action: string
}

export interface TeamTailPreviewRefundRow {
  orderId: string
  refundCents: number | string
}

export interface TeamTailPreviewOrder {
  orderId: string
  teamKey: string
  managerId: string
  teamName: string
  productName: string
  orderStatus: string
  completedAt: string | null
  kind: TeamTailPreviewKind
  /** 快照尾款（原始应付基准，不含并入的预付） */
  snapshotTailCents: number
  /** 快照预付金额（下单时固化） */
  snapshotPrepayCents: number
  /** 预付阶段最新状态：none / pending / paid / canceled / reversed / offset */
  prepayStatus: CommissionStageState | 'none'
  /** 未打款预付并入尾款的金额；> 0 即「0 预付订单」标记 */
  prepayRolledIntoTailCents: number
  /** 合格单已付尾款（从应付中扣除，防双付） */
  paidTailDeductionCents: number
  /** 合格单本次应结尾款（= 快照尾款 + 并入的未打款预付 − 已付尾款） */
  qualifiedTailCents: number
  /** 驳回单已付预付 */
  paidPrepayCents: number
  /** 驳回单已付尾款 */
  rejectedPaidTailCents: number
  /** 已实际退款金额 */
  refundedCents: number
  /** 冲正金额（无退款记录时参与扣减） */
  reversalCents: number
  /** 抵扣回收金额（已封顶） */
  offsetRecoveredCents: number
  /** 驳回单扣减合计 */
  deductionCents: number
  /** 本单对团队净额的影响 */
  netCents: number
  /** 未到期订单的潜在尾款（不计入净额） */
  pendingTailCents: number
  exceptionLabels: string[]
}

/** 本期抵扣的往期挂账来源 */
export interface TeamTailCarryInSource {
  settlementId: string
  settlementNo: string
  amountCents: number
}

export interface TeamTailPreviewTeam {
  teamKey: string
  managerId: string
  teamName: string
  orderCount: number
  qualifiedCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedCount: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  reversalCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingCount: number
  pendingTailCents: number
  exceptionCount: number
  /** 抵扣往期挂账前的本期净额 */
  preCarryNetAmountCents: number
  /** 本期抵扣的往期挂账合计（正数） */
  carryInCents: number
  /** 抵扣来源，便于追溯 */
  carryInSources: TeamTailCarryInSource[]
  /** 抵扣往期挂账后的净额 */
  netAmountCents: number
  /** payable：应付团队；carryover：净额为负，挂账结转 */
  settlementDirection: 'payable' | 'carryover'
  carryoverCents: number
}

export interface TeamTailPreviewTotals {
  teamCount: number
  orderCount: number
  qualifiedCount: number
  qualifiedTailCents: number
  /** 合格单中未打款预付并入尾款的合计（留痕「0 预付」） */
  prepayRolledIntoTailCents: number
  paidTailDeductionCents: number
  rejectedCount: number
  rejectedPaidPrepayCents: number
  rejectedPaidTailCents: number
  refundedCents: number
  offsetRecoveredCents: number
  rejectedDeductionCents: number
  pendingCount: number
  pendingTailCents: number
  exceptionCount: number
  /** 本期抵扣的往期挂账合计 */
  carryInCents: number
  netAmountCents: number
}

export interface TeamTailPreviewBatchInfo {
  id: string
  batchNo: string
  status: string
  settleMode: string
  managerId: string
  managerNameSnapshot: string
  completedAt: string | null
  fundingConfirmedAt: string | null
}

export interface TeamTailPreviewResult {
  batch: TeamTailPreviewBatchInfo
  teams: TeamTailPreviewTeam[]
  orders: TeamTailPreviewOrder[]
  totals: TeamTailPreviewTotals
  /** 只读预览的生成时间，重复打开不产生任何记录 */
  generatedAt: string
}

const EMPTY_TEAM_NAME = '未分组'

function toNumber(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 读路径时间字段统一转 ISO 瞬时（口径 A），避免前端二次 +8 */
function toDateTimeString(value: unknown): string | null {
  if (!value) return null
  return beijingWallClockToIso(value instanceof Date ? value : String(value)) || null
}

function buildTeamKey(managerId: string, teamName: string): string {
  return `${managerId}::${teamName || EMPTY_TEAM_NAME}`
}

function buildSnapshotMap(
  settlements: TeamTailPreviewSettlementRow[],
  actions: TeamTailPreviewActionRow[]
): {
  byOrder: Map<string, TeamTailPreviewSettlementRow[]>
  actionMap: Map<string, string[]>
  offsetRecoveredByOrder: Map<string, number>
  reversalByOrder: Map<string, number>
} {
  const byOrder = new Map<string, TeamTailPreviewSettlementRow[]>()
  for (const row of settlements) {
    const list = byOrder.get(row.orderId) || []
    list.push(row)
    byOrder.set(row.orderId, list)
  }
  const actionMap = new Map<string, string[]>()
  for (const row of actions) {
    const list = actionMap.get(row.settlementId) || []
    list.push(row.action)
    actionMap.set(row.settlementId, list)
  }
  const offsetRecoveredByOrder = new Map<string, number>()
  const reversalByOrder = new Map<string, number>()
  for (const row of settlements) {
    if (toNumber(row.direction) !== -1) continue
    const amount = Math.abs(toNumber(row.amountCents))
    if (!amount) continue
    if (row.offsetOrderId) {
      // 负数流水的 offsetOrderId 指向被抵扣的欠款订单，回收落在该订单上
      offsetRecoveredByOrder.set(
        row.offsetOrderId,
        (offsetRecoveredByOrder.get(row.offsetOrderId) || 0) + amount
      )
    } else {
      reversalByOrder.set(row.orderId, (reversalByOrder.get(row.orderId) || 0) + amount)
    }
  }
  return { byOrder, actionMap, offsetRecoveredByOrder, reversalByOrder }
}

function stageAmount(
  byOrder: Map<string, TeamTailPreviewSettlementRow[]>,
  actionMap: Map<string, string[]>,
  orderId: string,
  stage: 'prepay' | 'tail'
): { amountCents: number; state: CommissionStageState | 'none' } {
  const list = byOrder.get(orderId) || []
  const settlement = list.find(
    (row) => row.settleStage === stage && toNumber(row.direction) === 1
  )
  if (!settlement) return { amountCents: 0, state: 'none' }
  const state = deriveStageState(actionMap.get(settlement.id) || [])
  return {
    amountCents: state === 'paid' ? toNumber(settlement.amountCents) : 0,
    state,
  }
}

/** 纯计算：不访问数据库，便于单测覆盖各种退款/冲正/抵扣组合 */
export function computeTeamTailPreview(params: {
  batch: SettlementBatchRow
  members: TeamTailPreviewMemberRow[]
  settlements: TeamTailPreviewSettlementRow[]
  actions: TeamTailPreviewActionRow[]
  refunds: TeamTailPreviewRefundRow[]
  now?: string
}): TeamTailPreviewResult {
  const { batch } = params
  const batchId = String(batch.id || '')
  const { byOrder, actionMap, offsetRecoveredByOrder, reversalByOrder } = buildSnapshotMap(
    params.settlements,
    params.actions
  )
  const refundMap = new Map<string, number>()
  for (const row of params.refunds) {
    refundMap.set(row.orderId, toNumber(row.refundCents))
  }

  const orders: TeamTailPreviewOrder[] = params.members.map((member) => {
    const teamName = String(member.teamName || '').trim() || EMPTY_TEAM_NAME
    const managerId = String(member.managerId || batch.managerId || '')
    const teamKey = buildTeamKey(managerId, teamName)
    const orderStatus = String(member.orderStatus || '')
    const snapshotTailCents = toNumber(member.snapshotTailCents)
    const snapshotPrepayCents = toNumber(member.snapshotPrepayCents)
    const refundedCents = refundMap.get(member.orderId) || 0
    const reversalCents = reversalByOrder.get(member.orderId) || 0
    const offsetRecoveredRaw = offsetRecoveredByOrder.get(member.orderId) || 0
    const prepay = stageAmount(byOrder, actionMap, member.orderId, 'prepay')
    const tail = stageAmount(byOrder, actionMap, member.orderId, 'tail')
    // 只有「从未真正打款」的预付才并入尾款：无流水 / 待打款 / 已作废。
    // 已打款（paid）不能重复付；已冲正（reversed）、已抵扣（offset）说明资金已处理过，
    // 继续并入会重复出款或与退款流水冲突，保持原状态并交由人工核对。
    const prepayFoldable =
      prepay.state === 'none' || prepay.state === 'pending' || prepay.state === 'canceled'
    const unpaidPrepayCents = prepayFoldable
      ? Math.max(snapshotPrepayCents - prepay.amountCents, 0)
      : 0
    const exceptionLabels: string[] = []

    if (Number(member.deleted) === 1 || member.deleted === true) {
      exceptionLabels.push('订单已删除')
    }
    if (String(member.payoutBatchId || '') !== batchId) {
      exceptionLabels.push('批次成员已释放')
    }

    const base = {
      orderId: member.orderId,
      teamKey,
      managerId,
      teamName,
      productName: [member.productName, member.optionLabel].filter(Boolean).join(' / '),
      orderStatus,
      completedAt: toDateTimeString(member.completedAt),
      snapshotTailCents,
      snapshotPrepayCents,
      prepayStatus: prepay.state,
      prepayRolledIntoTailCents: 0,
      paidTailDeductionCents: 0,
      qualifiedTailCents: 0,
      paidPrepayCents: prepay.amountCents,
      rejectedPaidTailCents: tail.amountCents,
      refundedCents,
      reversalCents,
      offsetRecoveredCents: 0,
      deductionCents: 0,
      netCents: 0,
      pendingTailCents: 0,
      exceptionLabels,
    }

    if (exceptionLabels.length > 0) {
      return { ...base, kind: 'exception' as const }
    }

    if (orderStatus === 'rejected') {
      // 退款优先；无退款记录时才用冲正金额，避免同一笔钱扣两次
      const refundDeductCents = refundedCents > 0 ? refundedCents : reversalCents
      const grossPaidCents = prepay.amountCents + tail.amountCents
      const remainingBeforeOffset = Math.max(grossPaidCents - refundDeductCents, 0)
      const offsetRecoveredCents = Math.min(offsetRecoveredRaw, remainingBeforeOffset)
      const deductionCents = Math.max(
        grossPaidCents - refundDeductCents - offsetRecoveredCents,
        0
      )
      return {
        ...base,
        kind: 'rejected' as const,
        offsetRecoveredCents,
        deductionCents,
        netCents: -deductionCents,
      }
    }

    if (!member.snapshotId) {
      return { ...base, kind: 'exception' as const, exceptionLabels: ['缺少佣金快照'] }
    }
    if (!member.completedAt) {
      return {
        ...base,
        kind: 'pending' as const,
        prepayRolledIntoTailCents: unpaidPrepayCents,
        pendingTailCents: snapshotTailCents + unpaidPrepayCents,
      }
    }
    if (tail.state === 'reversed' || tail.state === 'offset') {
      return { ...base, kind: 'exception' as const, exceptionLabels: ['尾款已冲正或抵扣'] }
    }

    const paidTailDeductionCents = tail.amountCents
    const qualifiedTailCents = Math.max(
      snapshotTailCents + unpaidPrepayCents - paidTailDeductionCents,
      0
    )
    return {
      ...base,
      kind: 'qualified' as const,
      prepayRolledIntoTailCents: unpaidPrepayCents,
      paidTailDeductionCents,
      qualifiedTailCents,
      netCents: qualifiedTailCents,
    }
  })

  const teamMap = new Map<string, TeamTailPreviewTeam>()
  for (const order of orders) {
    const team =
      teamMap.get(order.teamKey) ||
      ({
        teamKey: order.teamKey,
        managerId: order.managerId,
        teamName: order.teamName,
        orderCount: 0,
        qualifiedCount: 0,
        qualifiedTailCents: 0,
        prepayRolledIntoTailCents: 0,
        paidTailDeductionCents: 0,
        rejectedCount: 0,
        rejectedPaidPrepayCents: 0,
        rejectedPaidTailCents: 0,
        refundedCents: 0,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        rejectedDeductionCents: 0,
        pendingCount: 0,
        pendingTailCents: 0,
        exceptionCount: 0,
        preCarryNetAmountCents: 0,
        carryInCents: 0,
        carryInSources: [],
        netAmountCents: 0,
        settlementDirection: 'payable',
        carryoverCents: 0,
      } satisfies TeamTailPreviewTeam)
    team.orderCount += 1
    if (order.kind === 'qualified') {
      team.qualifiedCount += 1
      // 应付基准 = 快照尾款 + 并入尾款的未打款预付（已付尾款在 net 中扣除）
      team.qualifiedTailCents += order.snapshotTailCents + order.prepayRolledIntoTailCents
      team.prepayRolledIntoTailCents += order.prepayRolledIntoTailCents
      team.paidTailDeductionCents += order.paidTailDeductionCents
    } else if (order.kind === 'rejected') {
      team.rejectedCount += 1
      team.rejectedPaidPrepayCents += order.paidPrepayCents
      team.rejectedPaidTailCents += order.rejectedPaidTailCents
      team.refundedCents += order.refundedCents
      team.reversalCents += order.reversalCents
      team.offsetRecoveredCents += order.offsetRecoveredCents
      team.rejectedDeductionCents += order.deductionCents
    } else if (order.kind === 'pending') {
      team.pendingCount += 1
      team.pendingTailCents += order.pendingTailCents
    } else {
      team.exceptionCount += 1
    }
    team.netAmountCents += order.netCents
    teamMap.set(team.teamKey, team)
  }

  const teams = [...teamMap.values()]
    .map((team) => ({
      ...team,
      preCarryNetAmountCents: team.netAmountCents,
      settlementDirection: (team.netAmountCents < 0 ? 'carryover' : 'payable') as
        | 'payable'
        | 'carryover',
      carryoverCents: team.netAmountCents < 0 ? Math.abs(team.netAmountCents) : 0,
    }))
    .sort((a, b) => a.teamName.localeCompare(b.teamName, 'zh-CN'))

  const totals = teams.reduce<TeamTailPreviewTotals>(
    (acc, team) => ({
      teamCount: acc.teamCount + 1,
      orderCount: acc.orderCount + team.orderCount,
      qualifiedCount: acc.qualifiedCount + team.qualifiedCount,
      qualifiedTailCents: acc.qualifiedTailCents + team.qualifiedTailCents,
      prepayRolledIntoTailCents:
        acc.prepayRolledIntoTailCents + team.prepayRolledIntoTailCents,
      paidTailDeductionCents: acc.paidTailDeductionCents + team.paidTailDeductionCents,
      rejectedCount: acc.rejectedCount + team.rejectedCount,
      rejectedPaidPrepayCents: acc.rejectedPaidPrepayCents + team.rejectedPaidPrepayCents,
      rejectedPaidTailCents: acc.rejectedPaidTailCents + team.rejectedPaidTailCents,
      refundedCents: acc.refundedCents + team.refundedCents,
      offsetRecoveredCents: acc.offsetRecoveredCents + team.offsetRecoveredCents,
      rejectedDeductionCents: acc.rejectedDeductionCents + team.rejectedDeductionCents,
      pendingCount: acc.pendingCount + team.pendingCount,
      pendingTailCents: acc.pendingTailCents + team.pendingTailCents,
      exceptionCount: acc.exceptionCount + team.exceptionCount,
      carryInCents: acc.carryInCents + team.carryInCents,
      netAmountCents: acc.netAmountCents + team.netAmountCents,
    }),
    {
      teamCount: 0,
      orderCount: 0,
      qualifiedCount: 0,
      qualifiedTailCents: 0,
      prepayRolledIntoTailCents: 0,
      paidTailDeductionCents: 0,
      rejectedCount: 0,
      rejectedPaidPrepayCents: 0,
      rejectedPaidTailCents: 0,
      refundedCents: 0,
      offsetRecoveredCents: 0,
      rejectedDeductionCents: 0,
      pendingCount: 0,
      pendingTailCents: 0,
      exceptionCount: 0,
      carryInCents: 0,
      netAmountCents: 0,
    }
  )

  return {
    batch: {
      id: batchId,
      batchNo: String(batch.batchNo || ''),
      status: String(batch.status || ''),
      settleMode: String(batch.settleMode || ''),
      managerId: String(batch.managerId || ''),
      managerNameSnapshot: String(batch.managerNameSnapshot || ''),
      completedAt: toDateTimeString(batch.completedAt),
      fundingConfirmedAt: toDateTimeString(batch.fundingConfirmedAt),
    },
    teams,
    orders,
    totals,
    generatedAt: params.now ? beijingWallClockToIso(params.now) : new Date().toISOString(),
  }
}

/** 实时读取批次成员与佣金数据，交给纯函数计算；全程只读 */
export async function readTeamTailPreview(
  batch: SettlementBatchRow
): Promise<TeamTailPreviewResult> {
  const batchId = String(batch.id || '')
  const members = (await query(
    `SELECT si.orderId AS orderId,
            o.managerId AS managerId,
            o.teamName AS teamName,
            o.status AS orderStatus,
            o.completedAt AS completedAt,
            o.payoutBatchId AS payoutBatchId,
            o.deleted AS deleted,
            o.productName AS productName,
            o.optionLabel AS optionLabel,
            s.id AS snapshotId,
            s.prepayAmountCents AS snapshotPrepayCents,
            s.tailAmountCents AS snapshotTailCents
     FROM settlement_items si
     JOIN orders o ON o.id = si.orderId
     LEFT JOIN commission_snapshots s ON s.orderId = si.orderId
     WHERE si.batchId = ? AND si.active = 1
     ORDER BY o.teamName ASC, si.orderId ASC`,
    [batchId]
  )) as TeamTailPreviewMemberRow[]

  if (members.length === 0) {
    return computeTeamTailPreview({
      batch,
      members: [],
      settlements: [],
      actions: [],
      refunds: [],
    })
  }

  const orderIds = [...new Set(members.map((member) => member.orderId).filter(Boolean))]
  const placeholders = orderIds.map(() => '?').join(', ')
  // 抵扣流水记在被抵销的应付订单上，offsetOrderId 才指向本批次的欠款订单，
  // 因此要同时按 offsetOrderId 捞取，否则驳回单的抵扣回收会漏算。
  const settlements = (await query(
    `SELECT id, orderId, settleStage, amountCents, direction, offsetOrderId
     FROM commission_settlements
     WHERE orderId IN (${placeholders}) OR offsetOrderId IN (${placeholders})`,
    [...orderIds, ...orderIds]
  )) as TeamTailPreviewSettlementRow[]

  const settlementIds = [...new Set(settlements.map((row) => row.id).filter(Boolean))]
  const actions =
    settlementIds.length === 0
      ? []
      : ((await query(
          `SELECT settlementId, action
           FROM commission_settlement_operations
           WHERE settlementId IN (${settlementIds.map(() => '?').join(', ')})
           ORDER BY createdAt ASC, id ASC`,
          settlementIds
        )) as TeamTailPreviewActionRow[])

  const refunds = (await query(
    `SELECT orderId, SUM(amountCents) AS refundCents
     FROM order_refunds
     WHERE orderId IN (${placeholders})
     GROUP BY orderId`,
    orderIds
  )) as TeamTailPreviewRefundRow[]

  return computeTeamTailPreview({ batch, members, settlements, actions, refunds })
}
