/** 每日收单接口返回结构（与服务端 utils/dailyOrders.ts 保持一致） */
import type { Order } from '@promo/shared/types'

/** 团队收款信息（服务端已脱敏，仅预付模式展示） */
export interface DailyOrderTeamPayment {
  teamUserId: string
  contactName: string
  payMethod: string
  payMethodLabel: string
  alipayAccountMasked: string
  cardNoMasked: string
  hasAlipayQr: boolean
  hasWechatQr: boolean
}

export interface DailyOrderTeamGroup {
  teamName: string
  /** 团队主账户 ID，用于查看完整收款信息 */
  teamUserId?: string
  /** 未建卡时为 null；服务端读取失败时不返回 */
  payment?: DailyOrderTeamPayment | null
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

/** 「收下全部已交单」批量收单结果 */
export interface ReceiveSubmittedResult {
  receivedCount: number
  skipped: Array<{ orderId: string; productName: string; reason: string }>
}

/** 按团队批量预付打款结果 */
export interface DailyPrepayBatchPaidResult {  date: string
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
