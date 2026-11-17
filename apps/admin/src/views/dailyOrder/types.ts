/** 每日收单接口返回结构（与服务端 utils/dailyOrders.ts 保持一致） */
import type { Order } from '@promo/shared/types'

export interface DailyOrderTeamGroup {
  teamName: string
  orderCount: number
  amount: number
  orders: Order[]
}

export interface DailyOrderManagerGroup {
  managerId: string
  managerName: string
  managerTeamName?: string
  orderCount: number
  amount: number
  teams: DailyOrderTeamGroup[]
}

export interface DailyOrderResult {
  date: string
  timeField: string
  timeFieldLabel: string
  groups: DailyOrderManagerGroup[]
  total: { orderCount: number; amount: number }
}
