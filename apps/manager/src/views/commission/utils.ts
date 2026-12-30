/**
 * 佣金管理页共享纯函数：脱敏、时间格式化、状态映射、经理身份读取
 */
import { getManagerId as getManagerIdFromStorage, orderStatusTagType, orderStatusText } from '@promo/shared/utils/helpers'
import type { Order } from '@promo/shared/types'

// 订单状态对应的标签类型
export const statusTagType = orderStatusTagType

// 订单状态中文文案
export const statusText = orderStatusText

// 脱敏与时间格式化统一使用 shared 实现（北京时区，分钟级）
export { formatTime, maskPhone, maskName } from '@promo/shared/utils/helpers'

// 获取当前经理 ID（shared 统一读取 manager_info.id）
export const getManagerId = (): string => getManagerIdFromStorage()

/**
 * 展示用推广费：驳回单按 0 展示（不改数据库原值），
 * 主列表与已发放明细合计统一走此口径，避免驳回单计入已发放金额
 */
export const displayProductPrice = (order: Order): number =>
  order.status === 'rejected' ? 0 : Number(order.productPrice) || 0

/** 展示口径的推广费合计：驳回单按 0 计入 */
export const sumDisplayProductPrice = (orders: Order[]): number =>
  orders.reduce((sum, order) => sum + displayProductPrice(order), 0)

/**
 * 审核结果展示：通过（含已发放）显示「合格」，驳回显示驳回原因，
 * 待审核或原因缺失显示「--」，不臆造为合格
 */
export const auditResultText = (order: Order): string => {
  if (order.status === 'rejected') return order.rejectReason || '--'
  if (order.status === 'pending') return '--'
  return '合格'
}
