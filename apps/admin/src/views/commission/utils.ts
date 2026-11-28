/**
 * 佣金管理页共享纯函数：脱敏、时间格式化、状态映射
 */
import type { Manager, Order, OrderCommissionStageStatus } from '@promo/shared/types'
import { orderStatusTagType, orderStatusText } from '@promo/shared/utils/helpers'

// 订单状态对应的标签类型
export const statusTagType = orderStatusTagType

// 订单状态中文文案
export const statusText = orderStatusText

// 脱敏与时间格式化统一使用 shared 实现（北京时区，分钟级）
export { formatTime, maskPhone, maskName } from '@promo/shared/utils/helpers'

// 根据经理 ID 获取经理团队名称
export const getManagerTeamName = (managers: Manager[], managerId: string) => {
  if (!managerId) return '--'
  const manager = managers.find(m => m.id === managerId)
  if (manager) {
    return manager.teamName || manager.name || manager.username || '--'
  }
  return '--'
}

/**
 * 展示用推广费：驳回单按 0 展示（不改数据库原值），
 * 与管理端/经理端已发放口径一致，避免驳回单计入合计
 */
export const displayProductPrice = (order: Order): number =>
  order.status === 'rejected' ? 0 : Number(order.productPrice) || 0

/** 展示口径的推广费合计：驳回单按 0 计入 */
export const sumDisplayProductPrice = (orders: Order[]): number =>
  orders.reduce((sum, order) => sum + displayProductPrice(order), 0)

/**
 * 审核结果展示：通过（含已发放）显示「合格」，驳回显示驳回原因，
 * 待审核或原因缺失显示「--」，不臆造为合格（与经理端口径一致）
 */
export const auditResultText = (order: Order): string => {
  if (order.status === 'rejected') return order.rejectReason || '--'
  if (order.status === 'pending') return '--'
  return '合格'
}

/** 佣金金额展示：后端以分为单位，前端转元并保留两位小数 */
export const formatCents = (cents?: number | null): string => {
  return ((Number(cents) || 0) / 100).toFixed(2)
}

/** 佣金阶段状态文案 */
export const commissionStageText = (status?: OrderCommissionStageStatus | null): string => {
  if (status === 'paid') return '已打款'
  if (status === 'canceled') return '已取消'
  if (status === 'reversed') return '已冲正'
  if (status === 'offset') return '已抵扣'
  return '待打款'
}

/** 佣金阶段状态标签色 */
export const commissionStageTagType = (
  status?: OrderCommissionStageStatus | null
): 'success' | 'info' | 'warning' | 'danger' => {
  if (status === 'paid') return 'success'
  if (status === 'reversed') return 'danger'
  if (status === 'canceled' || status === 'offset') return 'info'
  return 'warning'
}

/** 触发浏览器下载 Blob（Safari 下延迟释放 URL，避免立即释放导致下载中断） */
export const saveBlob = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
