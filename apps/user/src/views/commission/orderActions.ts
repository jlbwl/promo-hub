/**
 * 订单操作可用性判定：按钮可见/可用必须与订单状态一致
 */
import type { Order } from '@promo/shared/types'

type OrderStatus = Order['status']

/**
 * 仅待审核订单允许修改资金账号
 */
export const canSubmitFundAccount = (status: OrderStatus): boolean => status === 'pending'

/**
 * 仅待审核订单允许用户软删除
 */
export const canDeleteOrder = (status: OrderStatus): boolean => status === 'pending'

/**
 * 能否永久删除：判定由服务端按审核/收单/结算引用下发（canPurge），
 * 前端不再按状态推断。字段缺失说明判定不可用，按不可删处理，避免误删。
 */
export const canPurgeOrder = (order: Pick<Order, 'canPurge'>): boolean => order.canPurge === true

/**
 * 订单卡片操作提示：仅待审核状态可操作
 */
export const orderActionHint = (status: OrderStatus): string =>
  canSubmitFundAccount(status) || canDeleteOrder(status) ? '' : '仅待审核订单支持操作'

/**
 * 永久删除按钮禁用原因：直接展示服务端给出的阻断理由
 */
export const purgeDisabledReason = (
  order: Pick<Order, 'canPurge' | 'purgeBlockedReason'>
): string =>
  canPurgeOrder(order)
    ? ''
    : `${order.purgeBlockedReason || '订单状态已变化'}，不可永久删除`
