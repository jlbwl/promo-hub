import { formatDate } from '@promo/shared/utils/helpers'
import { get } from '@promo/shared/utils/request'
import type { Order } from '@promo/shared/types'

export interface SubmitResult {
  submittedCount: number
  groups: Array<{ productName: string; optionLabel: string; count: number }>
}

/** 一键撤销的跳过归类：同一原因合并计数（服务端口径） */
export interface RevokeSkippedReason {
  reason: string
  count: number
  orderIds: string[]
}

/** 一键撤销结果：成功数 + 跳过数 + 按原因分组的跳过明细 */
export interface RevokeResult {
  revoked: number
  skipped: number
  skippedReasons: RevokeSkippedReason[]
}

/** 分组维度：customer=姓名+手机号（默认），product=产品名称 */
export type SubmissionGroupBy = 'customer' | 'product'

/** 列表分组：客户组带手机号，产品组只按产品名称聚合 */
export interface SubmissionGroup {
  key: string
  title: string
  phone?: string
  orders: Order[]
}

/**
 * 已收单按自然日折叠的分组：
 * date 为收单日（北京时间 YYYY-MM-DD，与交单中心日历角标同源），
 * count / amount 为该日全量单量与金额合计，orders 为该日明细（服务端单日超量时只给最近若干条）。
 */
export interface ReceivedDayGroup {
  date: string
  count: number
  amount: number
  orders: Order[]
  hasMore: boolean
}

/** 待收单 / 已收单共用的列表状态 */
export interface ListState {
  list: Order[]
  /** 已收单按天折叠的分组（服务端 groupBy=receivedDay 下发） */
  days: ReceivedDayGroup[]
  total: number
  /** 已收单命中的自然日总数：分页单位是天 */
  totalDays: number
  page: number
  loading: boolean
  error: boolean
}

export const newListState = (): ListState => ({
  list: [],
  days: [],
  total: 0,
  totalDays: 0,
  page: 1,
  loading: false,
  error: false,
})

/** 全量拉取分页尺寸：每页 100 条循环拉取，避免一次接口过大 */
export const FULL_LOAD_PAGE_SIZE = 100
/** 待交单全量拉取的安全上限：10 页 × 100 条（保质期 3 天内的单量远超不出此范围） */
export const UNSUBMITTED_MAX_PAGES = 10
/** 待收单全量拉取的安全上限：20 页 × 100 条；超出时提示按交单日期缩小范围 */
export const PENDING_RECEIPT_MAX_PAGES = 20
/** 已收单保留服务端分页：分页单位是「天」，一页展示 7 个自然日（服务端 groupBy=receivedDay） */
export const RECEIVED_DAYS_PER_PAGE = 7
/** 已收单搜索防抖，避免每次输入都打接口 */
export const RECEIVED_SEARCH_DEBOUNCE_MS = 300

const textCompare = (a: string, b: string): number => a.localeCompare(b, 'zh-Hans-CN')

/** 组内时间排序字段：待交单看做单时间，待收单看交单时间 */
const orderTimeOf = (order: Order, field: 'createdAt' | 'submittedAt'): string =>
  (field === 'submittedAt' ? order.submittedAt : order.createdAt) || ''

/**
 * 全量拉取：按页循环拉完（或触达上限），按 id 去重，返回是否被上限截断。
 * 截断时页面会提示用户用筛选缩小范围，避免静默少数据。
 */
export const fetchAllOrders = async (
  baseParams: Record<string, string | number>,
  maxPages: number
): Promise<{ orders: Order[]; total: number; truncated: boolean }> => {
  const map = new Map<string, Order>()
  let total = 0
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await get<{ list: Order[]; total: number }>('/orders', {
      ...baseParams,
      page,
      pageSize: FULL_LOAD_PAGE_SIZE,
    })
    const list = res.data?.list || []
    total = res.data?.total || 0
    for (const order of list) map.set(order.id, order)
    if (list.length < FULL_LOAD_PAGE_SIZE || map.size >= total) break
  }
  const orders = [...map.values()]
  return { orders, total, truncated: orders.length < total }
}

/** 按当前维度分组，并在组内按稳定顺序排列 */
export const buildGroups = (
  orders: Order[],
  dimension: SubmissionGroupBy,
  timeField: 'createdAt' | 'submittedAt'
): SubmissionGroup[] => {
  const map = new Map<string, SubmissionGroup>()
  for (const order of orders) {
    const name = (order.userName || '').trim()
    const key =
      dimension === 'customer'
        ? `customer:${name}|${order.userPhone || ''}`
        : `product:${order.productName || ''}`
    const existing = map.get(key)
    if (existing) {
      existing.orders.push(order)
      continue
    }
    map.set(key, {
      key,
      title: dimension === 'customer' ? name || '未填写姓名' : order.productName || '未命名产品',
      phone: dimension === 'customer' ? order.userPhone || '' : undefined,
      orders: [order],
    })
  }

  const groups = [...map.values()]
  for (const group of groups) {
    group.orders.sort((a, b) => {
      // 产品组内先按选项，再按时间；客户组直接按时间
      if (dimension === 'product') {
        const byOption = textCompare(a.optionLabel || '', b.optionLabel || '')
        if (byOption !== 0) return byOption
      }
      const byTime = textCompare(orderTimeOf(a, timeField), orderTimeOf(b, timeField))
      return byTime !== 0 ? byTime : a.id.localeCompare(b.id)
    })
  }
  groups.sort((a, b) => {
    if (dimension === 'customer') {
      // 未填写姓名的组排最后，避免空值占住组列表开头
      const aEmpty = a.title === '未填写姓名'
      const bEmpty = b.title === '未填写姓名'
      if (aEmpty !== bEmpty) return aEmpty ? 1 : -1
      return textCompare(a.title, b.title) || textCompare(a.phone || '', b.phone || '')
    }
    return textCompare(a.title, b.title)
  })
  return groups
}

/**
 * 兜底分组：服务端未下发 days 时（老版本接口 / 测试桩）按收单时间自行归日。
 * 注意这只是降级路径：count/amount 仅覆盖当前已加载的订单，不代表当天全量。
 */
export const buildReceivedDayGroups = (orders: Order[]): ReceivedDayGroup[] => {
  const map = new Map<string, ReceivedDayGroup>()
  for (const order of orders) {
    // 归日必须走 formatDate（固定 +08:00）：本地 getDate 在西半球时区会整体错一天
    const date = order.receivedAt ? formatDate(order.receivedAt, 'YYYY-MM-DD') : ''
    const price = Number(order.productPrice) || 0
    const existing = map.get(date)
    if (existing) {
      existing.orders.push(order)
      existing.count += 1
      existing.amount += price
      continue
    }
    map.set(date, { date, count: 1, amount: price, orders: [order], hasMore: false })
  }

  const groups = [...map.values()]
  for (const group of groups) {
    group.orders.sort((a, b) => {
      // 组内按收单时间倒序（与服务端 ORDER BY markedAt DESC, id DESC 一致）
      const byTime = (b.receivedAt || '').localeCompare(a.receivedAt || '')
      return byTime !== 0 ? byTime : b.id.localeCompare(a.id)
    })
    group.amount = Math.round(group.amount * 100) / 100
  }
  groups.sort((a, b) => {
    // 收单时间缺失的历史单固定排最后，不参与日期倒序
    if (!a.date || !b.date) return a.date ? -1 : b.date ? 1 : 0
    return b.date.localeCompare(a.date)
  })
  return groups
}
