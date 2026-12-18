/**
 * 佣金页检索条件：列表加载与导出共用同一套参数口径，
 * 保证「页面看到的」与「导出表格里的」严格一致（条件、排序、分页外全量）。
 *
 * 枚举口径全部沿用后端已有取值，不新造状态：
 * - 结算状态：订单 status 白名单 pending / approved / pending_payment / settled / rejected
 * - 交单状态：orders.submitted 布尔标记（1=已交单，0=未交单）
 */
import type { Order } from '@promo/shared/types'

/** 结算状态筛选项：与佣金页状态胶囊、后端 ORDER_FILTER_STATUSES 一一对应 */
export const COMMISSION_STATUS_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待审核' },
  { value: 'approved', label: '已通过' },
  { value: 'pending_payment', label: '待发放' },
  { value: 'settled', label: '已发放' },
  { value: 'rejected', label: '已驳回' },
] as const

export type CommissionStatusFilter = (typeof COMMISSION_STATUS_OPTIONS)[number]['value']

/** 交单状态：all=不限，submitted=已交单（submitted=1），unsubmitted=未交单（submitted=0） */
export const SUBMITTED_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'submitted', label: '已交单' },
  { value: 'unsubmitted', label: '未交单' },
] as const

export type SubmittedFilter = (typeof SUBMITTED_OPTIONS)[number]['value']

/** 做单日期范围（YYYY-MM-DD，自然日闭区间，服务端按北京时间归日） */
const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** 只接受真实存在的日历日期（如 02-30 / 13-40 视为非法） */
const isYmd = (value: string): boolean => {
  if (!YMD_PATTERN.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export interface CommissionFilters {
  /** 关键字：姓名 / 手机号 / 产品名称 / 规格 / 订单号（服务端 keyword 模糊匹配） */
  keyword: string
  /** 结算状态 */
  status: CommissionStatusFilter
  /** 做单起始日，空串表示不限 */
  createdStartDate: string
  /** 做单结束日，空串表示不限 */
  createdEndDate: string
  /** 交单状态 */
  submitted: SubmittedFilter
}

export const createEmptyCommissionFilters = (): CommissionFilters => ({
  keyword: '',
  status: 'all',
  createdStartDate: '',
  createdEndDate: '',
  submitted: 'all',
})

/** 日期范围收敛：非法日期置空，起止颠倒时自动交换，保证区间语义稳定 */
export function normalizeDateRange(start: string, end: string): [string, string] {
  const safeStart = isYmd(start) ? start : ''
  const safeEnd = isYmd(end) ? end : ''
  if (safeStart && safeEnd && safeStart > safeEnd) return [safeEnd, safeStart]
  return [safeStart, safeEnd]
}

export const statusOptionLabel = (status: string): string =>
  COMMISSION_STATUS_OPTIONS.find((option) => option.value === status)?.label || '全部'

export const submittedOptionLabel = (submitted: SubmittedFilter): string =>
  SUBMITTED_OPTIONS.find((option) => option.value === submitted)?.label || '全部'

/** 做单日期展示文案：空=全部日期，同日=单日，否则区间 */
export function formatDateRange(start: string, end: string): string {
  if (!start) return ''
  if (!end || end === start) return start
  return `${start} 至 ${end}`
}

/** 是否存在除结算状态外的检索条件 */
export const hasExtraCommissionFilters = (filters: CommissionFilters): boolean =>
  !!filters.keyword.trim() ||
  !!filters.createdStartDate ||
  !!filters.createdEndDate ||
  filters.submitted !== 'all'

/** 是否存在任何检索条件（含结算状态） */
export const hasActiveCommissionFilters = (filters: CommissionFilters): boolean =>
  filters.status !== 'all' || hasExtraCommissionFilters(filters)

/**
 * 「筛选」按钮角标：统计面板内可设置的条件数量（结算状态 / 做单日期 / 交单状态）。
 * 关键字在搜索框内直接可见，不重复计数。
 */
export const countActiveFilters = (filters: CommissionFilters): number =>
  (filters.status !== 'all' ? 1 : 0) +
  (filters.createdStartDate ? 1 : 0) +
  (filters.submitted !== 'all' ? 1 : 0)

/**
 * 吸顶区条件摘要：只列出已生效的条件，结算状态移入面板后也在这里体现。
 * 无条件时返回空串，摘要行随之隐藏。
 */
export function describeActiveConditions(filters: CommissionFilters): string {
  const parts: string[] = []
  if (filters.status !== 'all') {
    parts.push(`结算状态 ${statusOptionLabel(filters.status)}`)
  }
  const dateText = formatDateRange(filters.createdStartDate, filters.createdEndDate)
  if (dateText) parts.push(`做单日期 ${dateText}`)
  if (filters.submitted !== 'all') {
    parts.push(submittedOptionLabel(filters.submitted))
  }
  const keyword = filters.keyword.trim()
  if (keyword) parts.push(`关键字「${keyword}」`)
  return parts.join(' · ')
}

/**
 * 列表 / 导出共用的查询参数：
 * - 空条件不下发，避免生成无意义参数；
 * - 状态、交单标记一律走白名单枚举值，不接受自由文本；
 * - 关键字去首尾空格后下发，LIKE 转义与索引说明见服务端。
 */
export function buildCommissionListParams(
  filters: CommissionFilters,
  page: number,
  pageSize: number
): Record<string, string | number> {
  const params: Record<string, string | number> = { page, pageSize }

  const keyword = filters.keyword.trim()
  if (keyword) params.keyword = keyword
  if (filters.status !== 'all') params.status = filters.status
  if (filters.createdStartDate) params.createdStartDate = filters.createdStartDate
  if (filters.createdEndDate) params.createdEndDate = filters.createdEndDate
  if (filters.submitted === 'submitted') {
    params.submitted = 1
  } else if (filters.submitted === 'unsubmitted') {
    params.submitted = 0
  }

  return params
}

/** 导出标题用：完整展示当前生效的检索口径 */
export function describeCommissionFilters(filters: CommissionFilters): string {
  const parts = [
    `结算状态：${statusOptionLabel(filters.status)}`,
    `做单日期：${formatDateRange(filters.createdStartDate, filters.createdEndDate) || '全部'}`,
    `交单状态：${submittedOptionLabel(filters.submitted)}`,
  ]
  const keyword = filters.keyword.trim()
  if (keyword) parts.push(`关键字：${keyword}`)
  return parts.join(' · ')
}

/** 导出文件名安全化：筛选文案里可能有空格/斜杠等文件系统敏感字符 */
export function sanitizeFilePart(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '_')
}

/**
 * 导出用行的「交单状态 / 收单状态」文案：与 RecordList 卡片标签同口径。
 * 交单标记只区分已/未交单；收单是独立表标记，单独一列展示。
 */
export const exportSubmittedText = (order: Order): string =>
  order.submitted ? '已交单' : '未交单'

export const exportReceivedText = (order: Order): string =>
  order.received ? '已收单' : '未收单'
