import { computed, onMounted, ref } from 'vue'
import { showToast } from 'vant'
import { del, post, put } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { logger } from '@promo/shared/utils/logger'
import type { Order } from '@promo/shared/types'
import { useSubmissionSummary } from '../../../composables/useSubmissionSummary'
import { getUserId } from '../../commission/utils'
import { normalizeDateRange } from '../../commission/query'
import { useOrderRecycleBin } from '../../commission/composables/useOrderRecycleBin'
import {
  exportSubmissionOrders,
  formatSubmissionDateRange,
  type SubmissionDateRange,
  type SubmissionExportTab,
} from '../exportOrders'
import { RECEIVED_DAYS_PER_PAGE, type SubmissionGroupBy } from './submissionData'
import { useUnsubmitted } from './useUnsubmitted'
import { usePendingReceipt } from './usePendingReceipt'
import { useReceived } from './useReceived'

export type {
  ReceivedDayGroup,
  RevokeResult,
  RevokeSkippedReason,
  SubmissionGroup,
  SubmissionGroupBy,
  SubmitResult,
} from './submissionData'
export { buildReceivedDayGroups } from './submissionData'

/**
 * 交单中心：待交单（排除式批量交单）、待收单（可撤回）、已收单（只读对账）。
 * 三个页签的状态与取数各自封装在 useUnsubmitted / usePendingReceipt / useReceived，
 * 这里只做组装：共享的分组维度、日期筛选、跨列表同步（左滑改单 / 删除）与页签切换。
 */
export function useSubmission() {
  const activeTab = ref<'unsubmitted' | 'pendingReceipt' | 'received'>('unsubmitted')
  // 汇总计数（页签计数 + 底部菜单角标共用同一份模块级状态，避免两处数字不一致）
  const { summary, loadSummary } = useSubmissionSummary()
  const refreshing = ref(false)

  // ============ 分组维度与展开状态（待交单 / 待收单共用） ============
  /** 待交单 / 待收单共用分组维度，默认按客户（姓名+手机号） */
  const groupBy = ref<SubmissionGroupBy>('customer')
  /** 展开状态按「页签 + 分组维度」分别记录，切换分组维度后切回来仍保留 */
  const expandedGroupKeys = ref<string[]>([])

  /** 切换分组维度：纯前端重新分组，不重新拉取，勾选/排除与各维度展开状态都保留 */
  const setGroupBy = (value: SubmissionGroupBy): void => {
    if (value === groupBy.value) return
    groupBy.value = value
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

  /** 交单成功后重置展开状态：新一批待交单按默认收起 */
  const resetExpandedGroups = (): void => {
    expandedGroupKeys.value = []
  }

  // ============ 日期筛选（唯一日期维度） ============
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

  // ============ 三个页签 ============
  const {
    unsubmittedOrders,
    unsubmittedLoading,
    unsubmittedError,
    unsubmittedTruncated,
    unsubmittedGroups,
    excludedIds,
    selectedCount,
    submitting,
    isExcluded,
    toggleExclude,
    groupSelectedCount,
    compoundOrdersToRemark,
    compoundOrdersMissingRemark,
    excludeOrders,
    submitAll,
    loadUnsubmitted,
    removeOrder: removeUnsubmittedOrder,
  } = useUnsubmitted({ groupBy, loadSummary, resetExpandedGroups })

  const {
    pendingReceiptState,
    pendingReceiptGroups,
    pendingReceiptTruncated,
    loadPendingReceipt,
    unsubmitOrder,
    revoking,
    revokeAllPendingReceipt,
    removeOrder: removePendingReceiptOrder,
  } = usePendingReceipt({ groupBy, dateRange, loadUnsubmitted, loadSummary })

  const {
    receivedState,
    receivedKeyword,
    setReceivedKeyword,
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
    removeOrder: removeReceivedOrder,
  } = useReceived({ dateRange, isActiveTab: () => activeTab.value === 'received' })

  const loadList = (tab: 'pendingReceipt' | 'received', targetPage = 1): Promise<boolean> =>
    tab === 'pendingReceipt' ? loadPendingReceipt() : loadReceived(targetPage)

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

  /** 删除订单：软删进回收站，各页签各自同步列表行与总量 */
  const deleteOrderAndSync = async (order: Order): Promise<boolean> => {
    try {
      const res = await del(`/user/orders/${order.id}`, { userId: getUserId() })
      if (res.code !== 0) {
        showToast(res.message || '删除失败')
        return false
      }
      removeUnsubmittedOrder(order)
      removePendingReceiptOrder(order)
      removeReceivedOrder(order)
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
