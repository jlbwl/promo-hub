/**
 * 商品销量口径（P3-4）
 *
 * 只有已通过审核、待发放、已结算的订单计入对外展示的销量；
 * 待审核、已驳回、已合并去重的记录都不代表成交，避免详情页销量虚高。
 * SQL 路径与此处状态集合必须保持一致。
 */
export const SALE_ORDER_STATUSES = ['approved', 'pending_payment', 'settled'] as const

const SALE_ORDER_STATUS_SET = new Set<string>(SALE_ORDER_STATUSES)

export function isSaleOrderStatus(status: unknown): boolean {
  return typeof status === 'string' && SALE_ORDER_STATUS_SET.has(status)
}
