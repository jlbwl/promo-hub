import { logger } from '@promo/shared/utils/logger'
import { ref, reactive, computed, onMounted } from 'vue'
import { showToast, showConfirmDialog } from 'vant'
import { get, post, put, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { Order } from '@promo/shared/types'
import { useSubmissionSummary } from '../../../composables/useSubmissionSummary'
import {
  buildSubmissionListParams,
  exportSubmissionOrders,
  type SubmissionExportTab,
} from '../exportOrders'

export interface SubmitResult {
  submittedCount: number
  groups: Array<{ productName: string; optionLabel: string; count: number }>
}

/** 待交单分组键：产品名 + 选项（与订单去重四要素的产品粒度一致） */
export interface SubmissionGroup {
  key: string
  productName: string
  optionLabel: string
  orders: Order[]
}

export const groupKeyOf = (order: Order): string =>
  `${order.productName || ''}${order.optionLabel || ''}`

/** 待交单全量拉取的安全上限：10 页 × 100 条（保质期 3 天内的单量远超不出此范围） */
const UNSUBMITTED_MAX_PAGES = 10
const UNSUBMITTED_PAGE_SIZE = 100
const LIST_PAGE_SIZE = 10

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
  const expandedGroups = ref<string[]>([])
  const submitting = ref(false)

  const loadUnsubmitted = async (): Promise<boolean> => {
    unsubmittedLoading.value = true
    try {
      const all: Order[] = []
      for (let page = 1; page <= UNSUBMITTED_MAX_PAGES; page += 1) {
        const res = await get<{ list: Order[]; total: number }>('/orders', {
          page,
          pageSize: UNSUBMITTED_PAGE_SIZE,
          status: 'pending',
          submitted: 0,
        })
        const list = res.data?.list || []
        all.push(...list)
        const total = res.data?.total || 0
        if (list.length < UNSUBMITTED_PAGE_SIZE || all.length >= total) break
      }
      unsubmittedOrders.value = all
      unsubmittedError.value = false
      // 数据刷新后剔除已不在待交单集合里的排除项/展开项，避免脏状态
      const aliveIds = new Set(all.map((order) => order.id))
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

  /** 按产品 + 选项分组（组内按做单时间升序，先做的先交） */
  const unsubmittedGroups = computed<SubmissionGroup[]>(() => {
    const map = new Map<string, SubmissionGroup>()
    for (const order of unsubmittedOrders.value) {
      const key = groupKeyOf(order)
      const existing = map.get(key)
      if (existing) {
        existing.orders.push(order)
      } else {
        map.set(key, {
          key,
          productName: order.productName || '',
          optionLabel: order.optionLabel || '',
          orders: [order],
        })
      }
    }
    return [...map.values()]
  })

  /** 本次将交单数量 = 全部待交单 - 被排除的例外 */
  const selectedCount = computed(() => unsubmittedOrders.value.length - excludedIds.value.length)

  const isExcluded = (id: string): boolean => excludedIds.value.includes(id)

  const toggleExclude = (id: string): void => {
    excludedIds.value = isExcluded(id)
      ? excludedIds.value.filter((item) => item !== id)
      : [...excludedIds.value, id]
  }

  const toggleGroupExpand = (key: string): void => {
    expandedGroups.value = expandedGroups.value.includes(key)
      ? expandedGroups.value.filter((item) => item !== key)
      : [...expandedGroups.value, key]
  }

  const isGroupExpanded = (key: string): boolean => expandedGroups.value.includes(key)

  /** 组内未排除数量（分组头展示用） */
  const groupSelectedCount = (group: SubmissionGroup): number =>
    group.orders.filter((order) => !isExcluded(order.id)).length

  /** 复合码订单是否已保存备注（备注在「保存备注」时已落库到订单上） */
  const hasSavedRemark = (order: Order): boolean => Boolean((order.remark || '').trim())

  /** 本次待交单中的复合码订单（未排除）：子任务名逐单不同，交单前需逐条保存备注 */
  const compoundOrdersToRemark = computed<Order[]>(() =>
    unsubmittedOrders.value.filter((order) => order.isCompoundCode === true && !isExcluded(order.id))
  )

  /** 仍未保存备注的复合码订单：存在时一键交单先回到备注面板，不直接提交 */
  const compoundOrdersMissingRemark = computed<Order[]>(() =>
    compoundOrdersToRemark.value.filter((order) => !hasSavedRemark(order))
  )

  // ============ 复合码备注弹窗（逐单填写，只保存备注 / 排除，不交单） ============
  const remarkDialogVisible = ref(false)
  const savingRemarks = ref(false)
  /** 复合码备注草稿：key=订单ID；保存成功后清空，交单时以订单上的 remark 为准 */
  const compoundRemarks = reactive<Record<string, string>>({})

  const openRemarkDialog = (): void => {
    // 剔除已不在本次交单范围的旧输入，避免把备注写到被排除/已消失的订单上
    const aliveIds = new Set(compoundOrdersToRemark.value.map((order) => order.id))
    Object.keys(compoundRemarks).forEach((id) => {
      if (!aliveIds.has(id)) delete compoundRemarks[id]
    })
    // 已保存过的备注预填，避免用户重复录入
    compoundOrdersToRemark.value.forEach((order) => {
      if (compoundRemarks[order.id] === undefined) compoundRemarks[order.id] = order.remark || ''
    })
    remarkDialogVisible.value = true
  }

  /**
   * 保存备注：已填写的逐单落库，未填写的复合码订单自动排除，然后关闭面板返回交单中心。
   * 这里只保存备注与排除状态，不发起交单；交单统一由「一键交单」触发。
   */
  const saveCompoundRemarks = async (): Promise<void> => {
    if (savingRemarks.value) return
    const orders = compoundOrdersToRemark.value
    if (orders.length === 0) {
      remarkDialogVisible.value = false
      return
    }

    const filled = orders
      .map((order) => ({ order, remark: (compoundRemarks[order.id] || '').trim() }))
      .filter((item) => item.remark)
    const missingIds = orders
      .filter((order) => !(compoundRemarks[order.id] || '').trim())
      .map((order) => order.id)

    if (filled.length > 0) {
      savingRemarks.value = true
      try {
        const results = await Promise.all(
          filled.map(({ order, remark }) =>
            put<{ orderId: string; remark: string }>(`/user/orders/${order.id}/remark`, { remark })
          )
        )
        const failed = results.find((res) => res.code !== 0)
        if (failed) {
          showToast(failed.message || '保存备注失败，请重试')
          return
        }
      } catch (error) {
        logger.error('保存订单备注失败:', error)
        showToast(getErrorMessage(error, '保存备注失败，请重试'))
        return
      } finally {
        savingRemarks.value = false
      }
    }

    // 未填备注的复合码订单自动排除：下次一键交单不会带上，避免绕过备注校验
    if (missingIds.length > 0) {
      excludedIds.value = [...new Set([...excludedIds.value, ...missingIds])]
    }
    remarkDialogVisible.value = false
    Object.keys(compoundRemarks).forEach((id) => delete compoundRemarks[id])

    if (filled.length > 0 && missingIds.length > 0) {
      showToast(`已保存 ${filled.length} 单备注，${missingIds.length} 单未填备注已排除`)
    } else if (filled.length > 0) {
      showToast(`已保存 ${filled.length} 单备注，可再次点击一键交单`)
    } else {
      showToast(`${missingIds.length} 单未填备注已排除，可前往交单群完成交单`)
    }

    // 重新拉取待交单，让订单带上已保存的 remark，供下次一键交单直接提交
    await loadUnsubmitted()
  }

  /** 去交单群交单：清单内全部复合码订单自动排除，关闭面板返回交单中心，不发起交单 */
  const goToGroupSubmission = (): void => {
    const ids = compoundOrdersToRemark.value.map((order) => order.id)
    if (ids.length > 0) {
      excludedIds.value = [...new Set([...excludedIds.value, ...ids])]
    }
    remarkDialogVisible.value = false
    Object.keys(compoundRemarks).forEach((id) => delete compoundRemarks[id])
    showToast(
      ids.length > 0
        ? `已排除 ${ids.length} 单复合码订单，请前往交单群完成交单`
        : '请前往交单群完成复合码产品交单'
    )
  }

  /**
   * 一键交单（排除式，统一交单入口）：
   * 复合码订单必须都已保存备注，否则先回到备注面板；已保存备注的随本次交单一并提交。
   */
  const submitAll = async (): Promise<void> => {
    if (submitting.value || selectedCount.value <= 0) return
    if (compoundOrdersMissingRemark.value.length > 0) {
      openRemarkDialog()
      return
    }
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
        expandedGroups.value = []
        Object.keys(compoundRemarks).forEach((id) => delete compoundRemarks[id])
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

  /** 手动废弃：单票软删进回收站（可恢复），与佣金页左滑删除同口径 */
  const discardOrder = async (order: Order): Promise<void> => {
    try {
      await showConfirmDialog({
        title: '废弃该单',
        message: `「${order.productName || '该订单'}」将移入回收站（可恢复）。确定废弃吗？`,
        confirmButtonText: '废弃',
        cancelButtonText: '再想想',
      })
    } catch {
      return
    }

    try {
      const res = await del(`/user/orders/${order.id}`)
      if (res.code === 0) {
        showToast('已废弃，移入回收站')
        unsubmittedOrders.value = unsubmittedOrders.value.filter((item) => item.id !== order.id)
        excludedIds.value = excludedIds.value.filter((id) => id !== order.id)
        window.dispatchEvent(new Event('submission-changed'))
        await loadSummary()
      } else {
        showToast(res.message || '废弃失败')
      }
    } catch (error) {
      logger.error('废弃订单失败:', error)
      showToast(getErrorMessage(error, '废弃失败'))
    }
  }

  // ============ 待收单 / 已收单（分页列表） ============
  interface ListState {
    list: Order[]
    page: number
    total: number
    loading: boolean
    error: boolean
  }

  const newListState = (): ListState => ({ list: [], page: 1, total: 0, loading: false, error: false })
  const pendingReceiptState = reactive<ListState>(newListState())
  const receivedState = reactive<ListState>(newListState())
  /** 交单日期筛选（YYYY-MM-DD，北京时间自然日）；空串=全部日期 */
  const submittedDate = ref('')
  const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

  const loadList = async (tab: 'pendingReceipt' | 'received', targetPage = 1): Promise<boolean> => {
    const state = tab === 'pendingReceipt' ? pendingReceiptState : receivedState
    state.loading = true
    try {
      // 列表与导出共用同一套筛选参数，避免两处口径漂移
      const params = buildSubmissionListParams(tab, submittedDate.value, targetPage, LIST_PAGE_SIZE)
      const res = await get<{ list: Order[]; total: number }>('/orders', params)
      state.list = res.data?.list || []
      state.total = res.data?.total || 0
      state.page = targetPage
      state.error = false
      // 当前页因数据变化被清空：回退上一页
      if (state.list.length === 0 && targetPage > 1) {
        return loadList(tab, targetPage - 1)
      }
      return true
    } catch (error) {
      logger.error('获取交单列表失败:', error)
      if (state.list.length === 0) state.error = true
      return false
    } finally {
      state.loading = false
    }
  }

  const listPageCount = (state: ListState): number =>
    Math.max(1, Math.ceil(state.total / LIST_PAGE_SIZE))

  const changeListPage = (tab: 'pendingReceipt' | 'received', target: number): void => {
    const state = tab === 'pendingReceipt' ? pendingReceiptState : receivedState
    if (target === state.page || target < 1 || target > listPageCount(state)) return
    void loadList(tab, target)
  }

  /** 切换交单日期：空串表示全部日期；日期变化后回到第 1 页重新拉取 */
  const setSubmittedDate = (date: string): void => {
    const next = DATE_PATTERN.test(date) ? date : ''
    if (next === submittedDate.value) return
    submittedDate.value = next
    if (activeTab.value !== 'unsubmitted') {
      void loadList(activeTab.value, 1)
    }
  }

  /** 导出当前页签 + 交单日期下的全部匹配记录（分页循环拉全量后生成 Excel） */
  const exporting = ref(false)
  const exportFilteredOrders = async (): Promise<void> => {
    if (exporting.value || activeTab.value === 'unsubmitted') return
    exporting.value = true
    try {
      const tab: SubmissionExportTab = activeTab.value
      const { count } = await exportSubmissionOrders(tab, submittedDate.value)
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

  /** 撤回交单：收单前可用；已收单的单服务端会跳过并在提示中说明 */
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
      const res = await post<{ updated: number; skippedReceived: number }>(
        '/user/orders/unsubmit',
        { orderIds: [order.id] }
      )
      if (res.code === 0) {
        showToast(res.message || '已撤回')
        window.dispatchEvent(new Event('submission-changed'))
        await Promise.all([loadList('pendingReceipt', pendingReceiptState.page), loadSummary()])
      } else {
        showToast(res.message || '撤回失败')
      }
    } catch (error) {
      logger.error('撤回交单失败:', error)
      showToast(getErrorMessage(error, '撤回失败'))
    }
  }

  // ============ 页签切换 / 刷新 ============
  const selectTab = (tab: 'unsubmitted' | 'pendingReceipt' | 'received'): void => {
    if (tab === activeTab.value) return
    activeTab.value = tab
    // 切换页签时恢复默认时间筛选（全部日期）：待交单没有交单时间不参与筛选；
    // 待收单 / 已收单重新进入时也从默认状态开始。直接赋值而非走 setSubmittedDate，
    // 避免与下面的 loadList 造成重复拉取。
    submittedDate.value = ''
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
    // 复合码逐单备注
    compoundOrdersToRemark,
    remarkDialogVisible,
    compoundRemarks,
    savingRemarks,
    saveCompoundRemarks,
    goToGroupSubmission,
    discardOrder,
    // 待收单 / 已收单
    pendingReceiptState,
    receivedState,
    submittedDate,
    setSubmittedDate,
    exporting,
    exportFilteredOrders,
    listPageCount,
    changeListPage,
    unsubmitOrder,
    // 通用
    selectTab,
    refreshData,
    retryCurrent,
  }
}
