import { computed, onUnmounted, reactive, ref } from 'vue'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import type { Order } from '@promo/shared/types'
import {
  buildSubmissionListParams,
  type SubmissionDateRange,
  type SubmissionListFilters,
} from '../exportOrders'
import {
  countActiveFilters,
  describeActiveConditions,
  type CommissionFilters,
  type CommissionStatusFilter,
  type SubmittedFilter,
} from '../../commission/query'
import {
  RECEIVED_DAYS_PER_PAGE,
  RECEIVED_SEARCH_DEBOUNCE_MS,
  buildReceivedDayGroups,
  newListState,
  type ListState,
  type ReceivedDayGroup,
} from './submissionData'

export interface UseReceivedOptions {
  /** 收单日期区间：已收单按收单时间归日 */
  dateRange: () => SubmissionDateRange
  /** 当前是否停留在已收单页签（筛选与搜索只在当前页签触发重新取数） */
  isActiveTab: () => boolean
}

/**
 * 已收单页签：按收单自然日折叠 + 天数分页 + 服务端关键词搜索 + 条件筛选（只读对账）。
 */
export function useReceived(options: UseReceivedOptions) {
  const { dateRange, isActiveTab } = options

  const receivedState = reactive<ListState>(newListState())

  /** 已收单搜索关键词：走服务端 keyword，覆盖全部已收单而不只是当前页 */
  const receivedKeyword = ref('')
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  // ============ 已收单筛选（结算状态 / 交单状态） ============
  // 条件与「佣金信息」页同源：取值来自 commission/query 的枚举白名单，
  // 角标计数与条件摘要直接复用其实现；日期只保留唯一日期维度，不再重复做单日期。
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

  /** 已收单分页单位是天：页数 = 命中天数 / 每页天数 */
  const listPageCount = (state: ListState): number =>
    Math.max(1, Math.ceil(state.totalDays / RECEIVED_DAYS_PER_PAGE))

  const changeListPage = (tab: 'pendingReceipt' | 'received', target: number): void => {
    // 待收单已取消分页，仅已收单保留翻页
    if (tab !== 'received') return
    if (target === receivedState.page || target < 1 || target > listPageCount(receivedState)) return
    void loadReceived(target)
  }

  /** 已收单模糊搜索：输入防抖后回到第 1 页，从服务端全量检索 */
  const setReceivedKeyword = (value: string): void => {
    receivedKeyword.value = value
    resetReceivedDayCollapse()
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      if (isActiveTab()) void loadReceived(1)
    }, RECEIVED_SEARCH_DEBOUNCE_MS)
  }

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
    if (isActiveTab()) void loadReceived(1)
  }

  /** 清空筛选条件：只复位面板内的条件，收单日期与搜索词保持不变 */
  const clearFilters = (): void => {
    if (filterCount.value === 0) return
    filterStatus.value = 'all'
    filterSubmitted.value = 'all'
    resetReceivedDayCollapse()
    if (isActiveTab()) void loadReceived(1)
  }

  /** 删除成功后同步移除列表行、天分组与总量，不留「共 0 单」的空组头 */
  const removeOrder = (order: Order): void => {
    if (!receivedState.list.some((item) => item.id === order.id)) return
    receivedState.list = receivedState.list.filter((item) => item.id !== order.id)
    receivedState.total = Math.max(0, receivedState.total - 1)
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

  onUnmounted(() => {
    if (searchTimer) clearTimeout(searchTimer)
  })

  return {
    receivedState,
    receivedKeyword,
    setReceivedKeyword,
    RECEIVED_DAYS_PER_PAGE,
    isReceivedDayExpanded,
    toggleReceivedDay,
    resetReceivedDayCollapse,
    receivedAllCollapsed,
    loadReceived,
    filterStatus,
    filterSubmitted,
    receivedFilters,
    filterCount,
    filterText,
    hasActiveFilters,
    applyFilters,
    clearFilters,
    listPageCount,
    changeListPage,
    removeOrder,
  }
}
