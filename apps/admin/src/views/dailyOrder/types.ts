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
