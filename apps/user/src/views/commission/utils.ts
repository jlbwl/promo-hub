/**
 * 佣金页共享纯函数：身份读取、脱敏、时间格式化、状态映射
 */
import type { TagType } from 'vant'
import { formatMoney, orderStatusText } from '@promo/shared/utils/helpers'
import type { OrderCommissionSummary } from '@promo/shared/types'

// 获取当前用户 ID
export const getUserId = () => {
  try {
    const info = JSON.parse(localStorage.getItem('user_info') || '{}') as { id?: string }
    return info.id || ''
  } catch (error) {
    console.warn('Failed to parse user_info from localStorage', error)
    return ''
  }
}

// 获取员工ID
export const getEmployeeId = () => {
  try {
    const info = JSON.parse(localStorage.getItem('employee_info') || '{}') as { id?: string }
    return info.id || ''
  } catch (error) {
    console.warn('Failed to parse employee_info from localStorage', error)
    return ''
  }
}

// 是否为员工账户
export const isEmployee = () => {
  return localStorage.getItem('login_type') === 'employee'
}

// 状态映射
export const statusType = (status: string): TagType => {
  const map: Record<string, TagType> = {
    pending: 'warning',
    approved: 'success',
    pending_payment: 'primary',
    settled: 'success',
    rejected: 'danger',
  }
  return map[status] || 'default'
}

// 状态文案
export const statusLabel = orderStatusText

// 脱敏与时间格式化统一使用 shared 实现（北京时区，分钟级）
export { formatTime, maskPhone, maskName } from '@promo/shared/utils/helpers'

/**
 * 预付比例展示：与用户端产品卡片、经理端保持同一口径
 * （最多两位小数并去掉末尾多余的 0）。未开启或为 0 时返回空字符串，不渲染标签。
 */
export const formatPrepayRatio = (ratio?: number | null): string => {
  if (ratio === null || ratio === undefined) return ''
  const value = Number(ratio)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${value.toFixed(2).replace(/\.?0+$/, '')}%`
}

export interface PrepayCardInfo {
  ratioText: string
  /** 预付金额（元，两位小数）；无已生成预付或已失效时为空 */
  amountText: string
  /** true 表示已生成但尚未打款，需用不同文案展示 */
  pending: boolean
}

/**
 * 卡片预付信息：比例取订单下单时固化的快照；
 * 金额只在预付流水有效时展示，已打款与待打款用不同文案区分。
 */
export const prepayCardInfo = (
  commission?: OrderCommissionSummary | null
): PrepayCardInfo => {
  if (!commission) return { ratioText: '', amountText: '', pending: false }
  const ratioText = formatPrepayRatio(commission.prepayRatio)
  const prepay = commission.prepay
  if (!prepay) return { ratioText, amountText: '', pending: false }
  if (prepay.status !== 'paid' && prepay.status !== 'pending') {
    return { ratioText, amountText: '', pending: false }
  }
  return {
    ratioText,
    amountText: formatMoney((Number(prepay.amountCents) || 0) / 100),
    pending: prepay.status === 'pending',
  }
}
