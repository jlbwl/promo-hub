import { logger } from '@promo/shared/utils/logger'
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { showToast, showConfirmDialog } from 'vant'
import { get, post, put, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { formatDate } from '@promo/shared/utils/helpers'
import type { Order } from '@promo/shared/types'
import { useSubmissionSummary } from '../../../composables/useSubmissionSummary'
import { getUserId } from '../../commission/utils'
import {
  countActiveFilters,
  describeActiveConditions,
  normalizeDateRange,
  type CommissionFilters,
  type CommissionStatusFilter,
  type SubmittedFilter,
} from '../../commission/query'
import { useOrderRecycleBin } from '../../commission/composables/useOrderRecycleBin'
import {
  buildSubmissionListParams,
  exportSubmissionOrders,
  formatSubmissionDateRange,
  type SubmissionDateRange,
  type SubmissionExportTab,
  type SubmissionListFilters,
} from '../exportOrders'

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

/** 全量拉取分页尺寸：每页 100 条循环拉取，避免一次接口过大 */
const FULL_LOAD_PAGE_SIZE = 100
/** 待交单全量拉取的安全上限：10 页 × 100 条（保质期 3 天内的单量远超不出此范围） */
const UNSUBMITTED_MAX_PAGES = 10
/** 待收单全量拉取的安全上限：20 页 × 100 条；超出时提示按交单日期缩小范围 */
const PENDING_RECEIPT_MAX_PAGES = 20
/** 已收单保留服务端分页：分页单位是「天」，一页展示 7 个自然日（服务端 groupBy=receivedDay） */
const RECEIVED_DAYS_PER_PAGE = 7
/** 已收单搜索防抖，避免每次输入都打接口 */
const RECEIVED_SEARCH_DEBOUNCE_MS = 300

const textCompare = (a: string, b: string): number => a.localeCompare(b, 'zh-Hans-CN')

/** 组内时间排序字段：待交单看做单时间，待收单看交单时间 */
const orderTimeOf = (order: Order, field: 'createdAt' | 'submittedAt'): string =>
  (field === 'submittedAt' ? order.submittedAt : order.createdAt) || ''

/**
 * 全量拉取：按页循环拉完（或触达上限），按 id 去重，返回是否被上限截断。
 * 截断时页面会提示用户用筛选缩小范围，避免静默少数据。
 */
const fetchAllOrders = async (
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
const buildGroups = (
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

/**
 * 交单中心：待交单（排除式批量交单）、待收单（可撤回）、已收单（只读对账）
 */
export function useSubmission() {
  const activeTab = ref<'unsubmitted' | 'pendingReceipt' | 'received'>('unsubmitted')
  // 汇总计数（页签计数 + 底部菜单角标共用同一份模块级状态，避免两处数字不一致）
  const { summary, loadSummary } = useSubmissionSummary()
  const refreshing = ref(false)

  // ============ 待交单（全量加载 + 排除式勾选） ============
  const unsubmittedOrders = ref<Order[]>([])
  const unsubmittedLoading = ref(false)
  const unsubmittedError = ref(false)
  /** 排除式勾选：默认全交，这里只记录被取消勾选的例外单 */
  const excludedIds = ref<string[]>([])
  /** 展开状态按「页签 + 分组维度」分别记录，切换分组维度后切回来仍保留 */
  const expandedGroupKeys = ref<string[]>([])
  const submitting = ref(false)
  /** 待交单 / 待收单共用分组维度，默认按客户（姓名+手机号） */
  const groupBy = ref<SubmissionGroupBy>('customer')
  const unsubmittedTruncated = ref(false)

  const loadUnsubmitted = async (): Promise<boolean> => {
    unsubmittedLoading.value = true
    try {
      const { orders, truncated } = await fetchAllOrders(
        { status: 'pending', submitted: 0 },
        UNSUBMITTED_MAX_PAGES
      )
      unsubmittedOrders.value = orders
      unsubmittedError.value = false
      unsubmittedTruncated.value = truncated
      if (truncated) {
        showToast(`待交单数据较多，已加载前 ${orders.length} 条，请先交单后再刷新`)
      }
      // 数据刷新后剔除已不在待交单集合里的排除项，避免脏状态
      const aliveIds = new Set(orders.map((order) => order.id))
      excludedIds.value = excludedIds.value.filter((id) => aliveIds.has(id))
      return true
    } catch (error) {
      logger.error('获取待交单列表失败:', error)
      if (unsubmittedOrders.value.length === 0) unsubmittedError.value = true
      return false
    } finally {
      unsubmittedLoading.value = false
    }
  }

  /** 待交单分组：客户组内按做单时间升序，产品组内按选项 + 做单时间升序 */
  const unsubmittedGroups = computed<SubmissionGroup[]>(() =>
    buildGroups(unsubmittedOrders.value, groupBy.value, 'createdAt')
  )

  /** 本次将交单数量 = 全部待交单 - 被排除的例外 */
  const selectedCount = computed(() => unsubmittedOrders.value.length - excludedIds.value.length)

  const isExcluded = (id: string): boolean => excludedIds.value.includes(id)

  const toggleExclude = (id: string): void => {
    excludedIds.value = isExcluded(id)
      ? excludedIds.value.filter((item) => item !== id)
      : [...excludedIds.value, id]
  }

  /** 展开键带页签与维度前缀：同一组在不同页签/维度下互不影响，切回来仍保留 */
  const expandKeyOf = (tab: 'unsubmitted' | 'pendingReceipt', key: string): string =>
    `${tab}:${groupBy.value}:${key}`

  const toggleGroupExpand = (tab: 'unsubmitted' | 'pendingReceipt', key: string): void => {
    const scoped = expandKeyOf(tab, key)
    expandedGroupKeys.value = expandedGroupKeys.value.includes(scoped)
      ? expandedGroupKeys.value.filter((item) => item !== scoped)
      : [...expandedGroupKeys.value, scoped]
  }

  const isGroupExpanded = (tab: 'unsubmitted' | 'pendingReceipt', key: string): boolean =>
    expandedGroupKeys.value.includes(expandKeyOf(tab, key))

  /** 切换分组维度：纯前端重新分组，不重新拉取，勾选/排除与各维度展开状态都保留 */
  const setGroupBy = (value: SubmissionGroupBy): void => {
    if (value === groupBy.value) return
    groupBy.value = value
  }

  /** 组内未排除数量（分组头展示用） */
  const groupSelectedCount = (group: SubmissionGroup): number =>
    group.orders.filter((order) => !isExcluded(order.id)).length

  /** 复合码订单是否已填写券商备注（备注已落库到订单 orders.remark） */
  const hasSavedRemark = (order: Order): boolean => Boolean((order.remark || '').trim())

  /** 本次待交单中的复合码订单（未排除）：交单前必须逐单填写券商备注 */
  const compoundOrdersToRemark = computed<Order[]>(() =>
    unsubmittedOrders.value.filter((order) => order.isCompoundCode === true && !isExcluded(order.id))
  )

  /** 仍未填写券商备注的复合码订单：存在时一键交单不直接提交，由页面提示左滑填写 */
  const compoundOrdersMissingRemark = computed<Order[]>(() =>
    compoundOrdersToRemark.value.filter((order) => !hasSavedRemark(order))
  )

  /** 批量排除：去微信交单群线下交单时，把不满足条件的订单从「已选中」切到「已排除」 */
  const excludeOrders = (ids: string[]): void => {
    if (ids.length === 0) return
    excludedIds.value = [...new Set([...excludedIds.value, ...ids])]
  }

  /**
   * 一键交单（排除式，统一交单入口）：
   * 复合码订单必须都已填写券商备注，否则由页面提示「N 单未填券商备注，请左滑填写」；
   * 已填写的随本次交单一并提交。
   */
  const submitAll = async (): Promise<void> => {
    if (submitting.value || selectedCount.value <= 0) return
    if (compoundOrdersMissingRemark.value.length > 0) return
    const remarks: Record<string, string> = {}
    compoundOrdersToRemark.value.forEach((order) => {
      const remark = (order.remark || '').trim()
      if (remark) remarks[order.id] = remark
    })
    await doSubmit(remarks)
  }

  /** 二次确认 + 提交；remarks 只在包含复合码订单时非空 */
  const doSubmit = async (remarks: Record<string, string>): Promise<void> => {
    const remarkCount = Object.keys(remarks).length
    try {
      await showConfirmDialog({
        title: '确认交单',
        message: excludedIds.value.length > 0
          ? `将交单 ${selectedCount.value} 单，排除 ${excludedIds.value.length} 单。交单后平台将在每日收单中核对。`
          : `将交单全部 ${selectedCount.value} 单。交单后平台将在每日收单中核对。`,
        confirmButtonText: '确认交单',
        cancelButtonText: '再检查一下',
      })
    } catch {
      return
    }

    submitting.value = true
    try {
      const res = await post<SubmitResult>('/user/orders/submit', {
        excludeIds: excludedIds.value,
        ...(remarkCount > 0 ? { remarks } : {}),
      })
      if (res.code === 0) {
        const count = res.data?.submittedCount || 0
        showToast(count > 0 ? `已交单 ${count} 单` : res.message || '没有可交单的订单')
        excludedIds.value = []
        expandedGroupKeys.value = []
        window.dispatchEvent(new Event('submission-changed'))
        await Promise.all([loadUnsubmitted(), loadSummary()])
      } else {
        showToast(res.message || '交单失败')
      }
    } catch (error) {
      logger.error('交单失败:', error)
      showToast(getErrorMessage(error, '交单失败，请重试'))
    } finally {
      submitting.value = false
    }
  }

  // ============ 待收单（全量分组） / 已收单（按天折叠 + 天数分页 + 模糊搜索） ============
  interface ListState {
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

  const newListState = (): ListState => ({
    list: [],
    days: [],
    total: 0,
    totalDays: 0,
    page: 1,
    loading: false,
    error: false,
  })
  const pendingReceiptState = reactive<ListState>(newListState())
  const receivedState = reactive<ListState>(newListState())
  /** 待收单是否因全量拉取上限被截断（提示用户用日期筛选缩小范围） */
  const pendingReceiptTruncated = ref(false)
  /**
   * 日期筛选（北京时间自然日）：待收单按交单时间归日、已收单按收单时间归日，
   * 与已收单按天折叠、日历角标同一口径。start 为空表示全部日期，end 与 start 相同即单日。
   */
  const submittedStartDate = ref('')
  const submittedEndDate = ref('')
  const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

  /** 当前日期筛选：end 缺省时按单日处理，列表与导出共用这一份 */
  const dateRange = (): SubmissionDateRange => ({
    start: submittedStartDate.value,
    end: submittedEndDate.value || submittedStartDate.value,
  })

  /** 页面展示文案：全部日期 / 单日 / 起 至 止 */
  const dateRangeText = computed(() => formatSubmissionDateRange(dateRange()))

  /** 待收单：全量拉取后前端分组，取消分页 */
  const loadPendingReceipt = async (): Promise<boolean> => {
    pendingReceiptState.loading = true
    try {
      const baseParams = buildSubmissionListParams(
        'pendingReceipt',
        dateRange(),
        1,
        FULL_LOAD_PAGE_SIZE
      )
      const { orders, total, truncated } = await fetchAllOrders(baseParams, PENDING_RECEIPT_MAX_PAGES)
      pendingReceiptState.list = orders
      pendingReceiptState.total = total
      pendingReceiptState.page = 1
      pendingReceiptState.error = false
      pendingReceiptTruncated.value = truncated
      if (truncated) {
        showToast(`待收单数据较多，已加载前 ${orders.length} 条，请用交单日期缩小范围`)
      }
      return true
    } catch (error) {
      logger.error('获取待收单列表失败:', error)
      if (pendingReceiptState.list.length === 0) pendingReceiptState.error = true
      return false
    } finally {
      pendingReceiptState.loading = false
    }
  }

  /** 待收单分组：客户组内按交单时间升序，产品组内按选项 + 交单时间升序 */
  const pendingReceiptGroups = computed<SubmissionGroup[]>(() =>
    buildGroups(pendingReceiptState.list, groupBy.value, 'submittedAt')
  )

  /** 已收单搜索关键词：走服务端 keyword，覆盖全部已收单而不只是当前页 */
  const receivedKeyword = ref('')
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  // ============ 已收单筛选（结算状态 / 交单状态） ============
  // 条件与「佣金信息」页同源：取值来自 commission/query 的枚举白名单，
  // 角标计数与条件摘要直接复用其实现；日期只保留上面那一个维度，不再重复做单日期。
  const filterStatus = ref<CommissionStatusFilter>('all')
  const filterSubmitted = ref<SubmittedFilter>('all')

  /** 当前生效的筛选条件：列表、导出与摘要共用同一份 */
  const receivedFilters = (): SubmissionListFilters => ({
    status: filterStatus.value,
    submitted: filterSubmitted.value,
  })

  /** 换算成佣金页的 CommissionFilters：关键字由已收单搜索框自己维护，日期由收单日期承担 */
  const asCommissionFilters = (): CommissionFilters => ({
    keyword: '',
    status: filterStatus.value,
    createdStartDate: '',
    createdEndDate: '',
    submitted: filterSubmitted.value,
  })

  /** 筛选按钮角标：与佣金页同一口径（结算状态 / 交单状态） */
  const filterCount = computed(() => countActiveFilters(asCommissionFilters()))

  /** 生效条件摘要：无条件时为空串，页面据此隐藏摘要行 */
  const filterText = computed(() => describeActiveConditions(asCommissionFilters()))

  /** 是否处于筛选状态：用于空态文案区分「没有数据」与「没有符合筛选条件的记录」 */
  const hasActiveFilters = computed(() => filterCount.value > 0)

  /**
   * 应用面板条件（结算状态 / 交单状态）：
   * 切页签不重置筛选，仅在已收单页签内即时生效。
   */
  const applyFilters = (patch: {
    status: CommissionStatusFilter
    submitted: SubmittedFilter
  }): void => {
    if (patch.status === filterStatus.value && patch.submitted === filterSubmitted.value) {
      return
    }
    filterStatus.value = patch.status
    filterSubmitted.value = patch.submitted
    resetReceivedDayCollapse()
    if (activeTab.value === 'received') void loadReceived(1)
  }

  /** 清空筛选条件：只复位面板内的条件，收单日期与搜索词保持不变 */
  const clearFilters = (): void => {
    if (filterCount.value === 0) return
    filterStatus.value = 'all'
    filterSubmitted.value = 'all'
    resetReceivedDayCollapse()
    if (activeTab.value === 'received') void loadReceived(1)
  }

  /**
   * 已收单：按收单自然日折叠，服务端以「天」为分页单位返回，
   * 同一天不会被页边界切开；日期 + 关键词一起下发。
   */
  const loadReceived = async (targetPage = 1): Promise<boolean> => {
    receivedState.loading = true
    try {
      const params = buildSubmissionListParams(
        'received',
        dateRange(),
        targetPage,
        RECEIVED_DAYS_PER_PAGE,
        receivedKeyword.value,
        receivedFilters()
      )
      const res = await get<{
        list: Order[]
        total: number
        days?: ReceivedDayGroup[]
        totalDays?: number
      }>('/orders', { ...params, groupBy: 'receivedDay' })
      const list = res.data?.list || []
      const days = res.data?.days && res.data.days.length > 0
        ? res.data.days
        : buildReceivedDayGroups(list)
      receivedState.list = list
      receivedState.days = days
      receivedState.total = res.data?.total || 0
      receivedState.totalDays = res.data?.totalDays ?? days.length
      receivedState.page = targetPage
      receivedState.error = false
      // 当前页因数据变化被清空：回退上一页
      if (days.length === 0 && targetPage > 1) {
        return await loadReceived(targetPage - 1)
      }
      return true
    } catch (error) {
      logger.error('获取已收单列表失败:', error)
      if (receivedState.list.length === 0) receivedState.error = true
      return false
    } finally {
      receivedState.loading = false
    }
  }

  const loadList = (tab: 'pendingReceipt' | 'received', targetPage = 1): Promise<boolean> =>
    tab === 'pendingReceipt' ? loadPendingReceipt() : loadReceived(targetPage)

  /** 已收单分页单位是天：页数 = 命中天数 / 每页天数 */
  const listPageCount = (state: ListState): number =>
    Math.max(1, Math.ceil(state.totalDays / RECEIVED_DAYS_PER_PAGE))

  const changeListPage = (tab: 'pendingReceipt' | 'received', target: number): void => {
    // 待收单已取消分页，仅已收单保留翻页
    if (tab !== 'received') return
    if (target === receivedState.page || target < 1 || target > listPageCount(receivedState)) return
    void loadReceived(target)
  }

  // ============ 已收单按天折叠（仅会话内记忆，默认全部展开） ============
  /** 只记录被收起的日期：默认展开，收起态集中管理，天页切换后仍可精确判断 */
  const collapsedReceivedDays = ref<string[]>([])

  const isReceivedDayExpanded = (date: string): boolean =>
    !collapsedReceivedDays.value.includes(date)

  const toggleReceivedDay = (date: string): void => {
    collapsedReceivedDays.value = isReceivedDayExpanded(date)
      ? [...collapsedReceivedDays.value, date]
      : collapsedReceivedDays.value.filter((item) => item !== date)
  }

  /** 重新取数（切页签 / 改日期 / 改关键词）后回到默认全部展开，避免筛出的单全被折叠看不到 */
  const resetReceivedDayCollapse = (): void => {
    collapsedReceivedDays.value = []
  }

  /** 当前页所有天都被收起：用于提示「数据还在，只是被折叠了」 */
  const receivedAllCollapsed = computed<boolean>(() =>
    receivedState.days.length > 0 &&
    receivedState.days.every((day) => !isReceivedDayExpanded(day.date))
  )

  /** 已收单模糊搜索：输入防抖后回到第 1 页，从服务端全量检索 */
  const setReceivedKeyword = (value: string): void => {
    receivedKeyword.value = value
    resetReceivedDayCollapse()
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      if (activeTab.value === 'received') void loadReceived(1)
    }, RECEIVED_SEARCH_DEBOUNCE_MS)
  }

  onUnmounted(() => {
    if (searchTimer) clearTimeout(searchTimer)
  })

  /** 单日切换（全部 / 今天 / 昨天 / 日历单选）：空串表示全部日期，起止同日 */
  const setSubmittedDate = (date: string): void => {
    const next = DATE_PATTERN.test(date) ? date : ''
    if (next === submittedStartDate.value && next === submittedEndDate.value) return
    submittedStartDate.value = next
    submittedEndDate.value = next
    resetReceivedDayCollapse()
    if (activeTab.value !== 'unsubmitted') {
      void loadList(activeTab.value, 1)
    }
  }

  /** 自定义区间：日期非法自动置空、起止颠倒自动交换，与列表/导出的区间口径一致 */
  const setSubmittedRange = (start: string, end: string): void => {
    const [safeStart, safeEnd] = normalizeDateRange(start, end)
    // 只有结束日没有起始日时视为「全部」，避免出现半截区间
    const nextStart = safeStart
    const nextEnd = safeStart ? safeEnd : ''
    if (nextStart === submittedStartDate.value && nextEnd === submittedEndDate.value) return
    submittedStartDate.value = nextStart
    submittedEndDate.value = nextEnd
    resetReceivedDayCollapse()
    if (activeTab.value !== 'unsubmitted') {
      void loadList(activeTab.value, 1)
    }
  }

  /** 导出当前页签 + 日期筛选下的全部匹配记录（分页循环拉全量后生成 Excel） */
  const exporting = ref(false)
  const exportFilteredOrders = async (): Promise<void> => {
    if (exporting.value || activeTab.value === 'unsubmitted') return
    exporting.value = true
    try {
      const tab: SubmissionExportTab = activeTab.value
      // 已收单的搜索词与筛选条件一并带入导出，保证导出与列表口径一致
      const keyword = tab === 'received' ? receivedKeyword.value : ''
      const filters = tab === 'received' ? receivedFilters() : undefined
      const { count } = await exportSubmissionOrders(tab, dateRange(), new Date(), keyword, filters)
      if (count === 0) {
        showToast('当前筛选下没有可导出的记录')
        return
      }
      showToast(`已导出 ${count} 条记录`)
    } catch (error) {
      logger.error('导出交单数据失败:', error)
      showToast(getErrorMessage(error, '导出失败，请稍后重试'))
    } finally {
      exporting.value = false
    }
  }

  /** 撤回交单：与一键撤销同一守卫，已收单/已审核/已进资金流程的单服务端会跳过并在提示中说明 */
  const unsubmitOrder = async (order: Order): Promise<void> => {
    try {
      await showConfirmDialog({
        title: '撤回交单',
        message: `「${order.productName || '该订单'}」撤回后将回到待交单。确定撤回吗？`,
        confirmButtonText: '撤回',
        cancelButtonText: '再想想',
      })
    } catch {
      return
    }

    try {
      const res = await post<{ updated: number; skippedReceived: number; skipped: number }>(
        '/user/orders/unsubmit',
        { orderIds: [order.id] }
      )
      if (res.code === 0) {
        showToast(res.message || '已撤回')
        window.dispatchEvent(new Event('submission-changed'))
        await Promise.all([loadPendingReceipt(), loadSummary()])
      } else {
        showToast(res.message || '撤回失败')
      }
    } catch (error) {
      logger.error('撤回交单失败:', error)
      showToast(getErrorMessage(error, '撤回失败'))
    }
  }

  // ============ 待收单：一键撤销（整页回退待交单） ============
  /** 撤销进行中：按钮 loading + 防连点（重复点击不会重复发请求） */
  const revoking = ref(false)

  /** 撤销结果文案：成功数 + 跳过原因，与接口 data 同源，避免前后端两套说法 */
  const describeRevokeResult = (data: RevokeResult | null | undefined): string => {
    const detail = (data?.skippedReasons || [])
      .filter((item) => item.count > 0)
      .map((item) => `${item.reason} ${item.count} 单`)
      .join('、')
    const revoked = data?.revoked || 0
    if (revoked > 0) {
      return detail
        ? `已撤销 ${revoked} 单，跳过 ${data?.skipped || 0} 单（${detail}）`
        : `已撤销 ${revoked} 单`
    }
    return detail ? `没有可撤销的订单（${detail}）` : '没有可撤销的订单'
  }

  /**
   * 一键撤销：把待收单页签当前整页（含交单日期筛选）的订单回退到待交单。
   * 已收单、已进入佣金/结算/审核流程的订单由服务端拦截并在结果里说明，资金数据不动。
   */
  const revokeAllPendingReceipt = async (): Promise<void> => {
    if (revoking.value) return
    const targets = pendingReceiptState.list
    if (targets.length === 0) {
      showToast('暂无可撤销的订单')
      return
    }

    try {
      await showConfirmDialog({
        title: '一键撤销交单',
        message: `将撤销本页 ${targets.length} 单交单，撤销后回到「待交单」。已收单或已进入佣金/结算流程的订单会自动跳过。`,
        confirmButtonText: '确认撤销',
        cancelButtonText: '再想想',
        confirmButtonColor: '#9c382d',
      })
    } catch {
      return
    }

    revoking.value = true
    try {
      const res = await post<RevokeResult>('/user/orders/revoke', {
        orderIds: targets.map((order) => order.id),
      })
      if (res.code === 0) {
        showToast(describeRevokeResult(res.data))
        window.dispatchEvent(new Event('submission-changed'))
        // 待收单减、待交单增：两个列表与角标计数一起刷新，避免页签数字互相打架
        await Promise.all([loadPendingReceipt(), loadUnsubmitted(), loadSummary()])
      } else {
        showToast(res.message || '撤销失败')
      }
    } catch (error) {
      logger.error('一键撤销交单失败:', error)
      showToast(getErrorMessage(error, '撤销失败，请重试'))
    } finally {
      revoking.value = false
    }
  }

  // ============ 左滑操作（券商备注 / 提交资金号 / 删除） ============
  /** 把字段改动同步到所有持有该订单的列表，避免切页签后看到旧值 */
  const patchOrder = (order: Order, patch: Partial<Order>): void => {
    const lists = [unsubmittedOrders.value, pendingReceiptState.list, receivedState.list]
    lists.forEach((list) => {
      list.forEach((item) => {
        if (item.id === order.id) Object.assign(item, patch)
      })
    })
  }

  /**
   * 券商备注：写 orders.remark（与管理端每日收单「填写备注」共用一列，允许互相覆盖和清空）。
   * 服务端只放开本人、待审核且未收单的订单。
   */
  const saveOrderRemark = async (order: Order, remark: string): Promise<boolean> => {
    try {
      const res = await put<{ orderId: string; remark: string }>(
        `/user/orders/${order.id}/remark`,
        { remark }
      )
      if (res.code !== 0) {
        showToast(res.message || '保存备注失败')
        return false
      }
      patchOrder(order, { remark: res.data?.remark ?? remark })
      showToast(remark ? '券商备注已保存' : '券商备注已清空')
      return true
    } catch (error) {
      logger.error('保存券商备注失败:', error)
      showToast(getErrorMessage(error, '保存备注失败'))
      return false
    }
  }

  /** 提交资金号：仅待审核订单可改（服务端同口径） */
  const submitFundAccountForOrder = async (
    order: Order,
    fundAccount: string
  ): Promise<boolean> => {
    try {
      const res = await post('/user/orders/fund-account', {
        userId: getUserId(),
        orderId: order.id,
        fundAccount,
      })
      if (res.code !== 0) {
        showToast(res.message || '提交失败')
        return false
      }
      patchOrder(order, { fundAccount })
      showToast('提交成功')
      return true
    } catch (error) {
      logger.error('提交资金号失败:', error)
      showToast(getErrorMessage(error, '提交失败'))
      return false
    }
  }

  /** 删除订单：软删进回收站，同步移除列表行与排除状态 */
  const deleteOrderAndSync = async (order: Order): Promise<boolean> => {
    try {
      const res = await del(`/user/orders/${order.id}`, { userId: getUserId() })
      if (res.code !== 0) {
        showToast(res.message || '删除失败')
        return false
      }
      if (pendingReceiptState.list.some((item) => item.id === order.id)) {
        pendingReceiptState.total = Math.max(0, pendingReceiptState.total - 1)
      }
      if (receivedState.list.some((item) => item.id === order.id)) {
        receivedState.total = Math.max(0, receivedState.total - 1)
        // 天分组同步：删除后当天若已无单，整组移除，不留「共 0 单」的空组头
        let removedDays = 0
        receivedState.days = receivedState.days.reduce<ReceivedDayGroup[]>((days, day) => {
          if (!day.orders.some((item) => item.id === order.id)) {
            days.push(day)
            return days
          }
          const orders = day.orders.filter((item) => item.id !== order.id)
          if (orders.length === 0) {
            removedDays += 1
            return days
          }
          const amount = Math.round((day.amount - (Number(order.productPrice) || 0)) * 100) / 100
          days.push({ ...day, orders, count: Math.max(0, day.count - 1), amount: Math.max(0, amount) })
          return days
        }, [])
        receivedState.totalDays = Math.max(0, receivedState.totalDays - removedDays)
      }
      unsubmittedOrders.value = unsubmittedOrders.value.filter((item) => item.id !== order.id)
      pendingReceiptState.list = pendingReceiptState.list.filter((item) => item.id !== order.id)
      receivedState.list = receivedState.list.filter((item) => item.id !== order.id)
      excludedIds.value = excludedIds.value.filter((id) => id !== order.id)
      showToast('已移至回收站')
      window.dispatchEvent(new Event('submission-changed'))
      void loadSummary()
      return true
    } catch (error) {
      logger.error('删除订单失败:', error)
      showToast(getErrorMessage(error, '删除失败'))
      return false
    }
  }

  // ============ 页签切换 / 刷新 ============
  const selectTab = (tab: 'unsubmitted' | 'pendingReceipt' | 'received'): void => {
    if (tab === activeTab.value) return
    activeTab.value = tab
    // 切换页签时日期与关键词恢复默认（待交单没有交单时间不参与日期筛选）；
    // 直接赋值而非走 setter，避免与下面的加载造成重复拉取。
    // 筛选面板条件（结算状态 / 交单状态）不重置，与佣金页一致：切回来仍是上次的条件。
    submittedStartDate.value = ''
    submittedEndDate.value = ''
    receivedKeyword.value = ''
    resetReceivedDayCollapse()
    if (tab === 'unsubmitted') {
      void loadUnsubmitted()
    } else {
      void loadList(tab, 1)
    }
    void loadSummary()
  }

  const refreshData = async (): Promise<void> => {
    const tasks: Promise<unknown>[] = [loadSummary()]
    if (activeTab.value === 'unsubmitted') {
      tasks.push(loadUnsubmitted())
    } else {
      tasks.push(loadList(activeTab.value, 1))
    }
    await Promise.all(tasks)
    refreshing.value = false
  }

  const retryCurrent = (): void => {
    if (activeTab.value === 'unsubmitted') {
      void loadUnsubmitted()
    } else {
      void loadList(activeTab.value)
    }
  }

  // ============ 回收站（与「佣金信息」页共用 useOrderRecycleBin） ============
  const {
    showRecycleBin,
    deletedOrders,
    batchPurging,
    openRecycleBin,
    handleRestore,
    handlePurge,
    handleBatchPurge,
  } = useOrderRecycleBin({
    onRestored: async () => {
      // 恢复后的订单可能落在任一页签：当前页签列表与角标计数一起刷新
      await Promise.all([
        activeTab.value === 'unsubmitted' ? loadUnsubmitted() : loadList(activeTab.value, 1),
        loadSummary(),
      ])
      window.dispatchEvent(new Event('submission-changed'))
    },
  })

  onMounted(() => {
    void loadSummary()
    void loadUnsubmitted()
  })

  return {
    activeTab,
    summary,
    refreshing,
    // 待交单
    unsubmittedOrders,
    unsubmittedLoading,
    unsubmittedError,
    unsubmittedGroups,
    excludedIds,
    selectedCount,
    submitting,
    isExcluded,
    toggleExclude,
    toggleGroupExpand,
    isGroupExpanded,
    groupSelectedCount,
    submitAll,
    groupBy,
    setGroupBy,
    unsubmittedTruncated,
    // 复合码逐单备注（交单前置校验）
    compoundOrdersToRemark,
    compoundOrdersMissingRemark,
    excludeOrders,
    // 左滑操作
    saveOrderRemark,
    submitFundAccountForOrder,
    deleteOrderAndSync,
    // 待收单 / 已收单
    pendingReceiptState,
    pendingReceiptGroups,
    pendingReceiptTruncated,
    receivedState,
    receivedKeyword,
    setReceivedKeyword,
    // 已收单：按天折叠（天数分页 + 折叠状态，仅会话内记忆）
    RECEIVED_DAYS_PER_PAGE,
    isReceivedDayExpanded,
    toggleReceivedDay,
    receivedAllCollapsed,
    // 日期筛选（唯一日期维度：待收单=交单日期，已收单=收单日期，支持单日与区间）
    submittedStartDate,
    submittedEndDate,
    dateRangeText,
    setSubmittedDate,
    setSubmittedRange,
    // 已收单：筛选（结算状态 / 交单状态，与佣金信息同口径）
    filterStatus,
    filterSubmitted,
    filterCount,
    filterText,
    hasActiveFilters,
    applyFilters,
    clearFilters,
    // 已收单：回收站（查看 / 恢复 / 永久删除）
    showRecycleBin,
    deletedOrders,
    batchPurging,
    openRecycleBin,
    handleRestore,
    handlePurge,
    handleBatchPurge,
    exporting,
    exportFilteredOrders,
    listPageCount,
    changeListPage,
    unsubmitOrder,
    // 待收单：一键撤销
    revoking,
    revokeAllPendingReceipt,
    // 通用
    selectTab,
    refreshData,
    retryCurrent,
  }
}
