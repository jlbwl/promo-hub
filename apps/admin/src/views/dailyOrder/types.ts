/** 每日收单接口返回结构（与服务端 utils/dailyOrders.ts 保持一致） */
import type { Order } from '@promo/shared/types'

export interface DailyOrderTeamGroup {
  teamName: string
  orderCount: number
  /** 原推广费口径，保留用于兼容 */
  amount: number
  /** 已收单数量（只计数，不参与金额统计） */
  receivedCount: number
  /** 应发预付款（分） */
  prepayAmountCents: number
  orders: Order[]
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

/** 按团队批量预付打款结果 */
export interface DailyPrepayBatchPaidResult {
  date: string
  teamName: string
  managerId: string
  paidCount: number
  paidAmountCents: number
  /** 本次实际打款成功的明细（不含渠道维度），导出以其为准 */
  paid: Array<{
    settlementId: string
    orderId: string
    amountCents: number
    paidAt: string
  }>
  /** 因已打款/已作废/已冲正/已抵扣被跳过的明细 */
  skipped: Array<{
    settlementId: string
    orderId: string
    reason: string
  }>
}

export interface DailyOrderResult {
  date: string
  timeField: string
  timeFieldLabel: string
  groups: DailyOrderManagerGroup[]
  total: {
    orderCount: number
    amount: number
    receivedCount: number
    /** 应发预付款（分） */
    prepayAmountCents: number
  }
}
