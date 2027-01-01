import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import { type MastStatItem } from '../../../components/MastStats.vue'
import { SUBMISSION_USAGE_GUIDE } from '../../../components/usageGuides'
import { useSubmission, type ReceivedDayGroup } from '../../submission/composables/useSubmission'
import { type SwipeActionKey, type SwipeActionPhase } from '../../submission/components/OrderSwipeActions.vue'
import { useSwipeActionWidth, useSwipeRow } from '../../../composables/useSwipeRow'
import { canDeleteOrder, canSubmitFundAccount } from '../../commission/orderActions'
import type { CommissionStatusFilter, SubmittedFilter } from '../../commission/query'
import { formatDate, formatMoney } from '@promo/shared/utils/helpers'
import { get } from '@promo/shared/utils/request'
import { logger } from '@promo/shared/utils/logger'
import { formatTime, maskPhone, statusType, statusLabel } from '../../commission/utils'
import type { Order } from '@promo/shared/types'
import type { CalendarDayItem, SwipeCellInstance } from 'vant'

/**
 * SubmissionView 的页面逻辑：只做搬迁，绑定名与行为保持不变，模板与样式留在 SFC 内。
 */
export function useSubmissionView() {
  const {
    activeTab,
    summary,
    refreshing,
    unsubmittedOrders,
    unsubmittedLoading,
    unsubmittedError,
    unsubmittedGroups,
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
    compoundOrdersMissingRemark,
    excludeOrders,
    saveOrderRemark,
    submitFundAccountForOrder,
    deleteOrderAndSync,
    pendingReceiptState,
    pendingReceiptGroups,
    pendingReceiptTruncated,
    receivedState,
    receivedKeyword,
    setReceivedKeyword,
    // 已收单：按天折叠（天数分页 + 折叠状态）
    RECEIVED_DAYS_PER_PAGE,
    isReceivedDayExpanded,
    toggleReceivedDay,
    receivedAllCollapsed,
    // 唯一的日期筛选：待收单=交单日期，已收单=收单日期，支持单日与区间
    submittedStartDate,
    submittedEndDate,
    dateRangeText,
    setSubmittedDate,
    setSubmittedRange,
    // 已收单筛选（结算状态 / 交单状态）与回收站（入口在待交单）
    filterStatus,
    filterSubmitted,
    filterCount,
    filterText,
    hasActiveFilters,
    applyFilters,
    clearFilters,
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
    revoking,
    revokeAllPendingReceipt,
    selectTab,
    refreshData,
    retryCurrent,
  } = useSubmission()

  // ============ 日期筛选（唯一日期维度，支持单日与自定义区间） ============
  const showDatePopup = ref(false)

  /** 本地日历日期串（YYYY-MM-DD）：不能用 toISOString，避免 UTC 偏移导致日期前后错一天 */
  const formatLocalDate = (date: Date): string =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

  const todayStr = computed(() => formatLocalDate(new Date()))
  const yesterdayStr = computed(() => {
    const date = new Date()
    date.setDate(date.getDate() - 1)
    return formatLocalDate(date)
  })

  /** 区间日历的默认定位：已选区间优先，未选时落在今天 */
  const calendarDefaultDate = computed<Date[] | undefined>(() => {
    if (!submittedStartDate.value) return undefined
    const start = new Date(`${submittedStartDate.value}T00:00:00`)
    const end = new Date(`${submittedEndDate.value || submittedStartDate.value}T00:00:00`)
    return [start, end]
  })
  // 交单中心上线时间在 2026 年，留足两年历史区间；未来日期不可选
  const calendarMinDate = computed(() => new Date(new Date().getFullYear() - 2, 0, 1))
  const calendarMaxDate = computed(() => new Date())

  /** 区间日历确认：单日选择起止相同，区间按起止自然日闭区间下发 */
  const onDateConfirm = (date: Date | Date[]): void => {
    const dates = Array.isArray(date) ? date : [date]
    if (dates.length === 0) return
    const start = formatLocalDate(dates[0])
    const end = dates[1] ? formatLocalDate(dates[1]) : start
    setSubmittedRange(start, end)
    showDatePopup.value = false
  }

  // ============ 已收单筛选面板（复用「佣金信息」页的组件与条件口径） ============
  const showFilterSheet = ref(false)

  const onApplyFilter = (payload: {
    status: CommissionStatusFilter
    submitted: SubmittedFilter
  }): void => {
    applyFilters({ status: payload.status, submitted: payload.submitted })
  }

  // ============ 已收单：按收单自然日折叠 ============
  /** 天分组标题的比较基准：分组日期是北京时区自然日，今天/昨天也必须按北京时间取 */
  const receivedTodayStr = computed(() => formatDate(new Date(), 'YYYY-MM-DD'))
  const receivedYesterdayStr = computed(() =>
    formatDate(new Date(Date.now() - 24 * 60 * 60 * 1000), 'YYYY-MM-DD')
  )

  /** 组头标题：今天 / 昨天 / 12月18日（跨年补年份），无收单时间的历史单单独成组 */
  const receivedDayTitle = (date: string): string => {
    if (!date) return '收单时间未知'
    if (date === receivedTodayStr.value) return '今天'
    if (date === receivedYesterdayStr.value) return '昨天'
    const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`
    // 只省略当年的年份，跨年仍带年份，避免「12月18日」指向哪一年产生歧义
    return date.slice(0, 4) === receivedTodayStr.value.slice(0, 4) ? label : `${date.slice(0, 4)}年${label}`
  }

  /** 天分组明细区的 id：承载 aria-controls，收起时不渲染 */
  const receivedDayPanelId = (date: string): string => `received-day-${date || 'unknown'}`

  /** 已驳回订单的驳回原因：仅驳回状态且确有内容时返回，空值与空白串不占位 */
  const rejectReasonText = (order: Order): string =>
    order.status === 'rejected' ? (order.rejectReason || '').trim() : ''

  /** 已收单天分组列表容器：折叠时用它找滚动父级与相邻参照元素 */
  const receivedListEl = ref<HTMLElement | null>(null)

  /** 最近的纵向滚动容器（此页是 .tabbar-content 内部滚动，不能直接改 window.scrollTop） */
  const findScrollParent = (el: HTMLElement | null): HTMLElement | null => {
    let node = el?.parentElement || null
    while (node) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
      node = node.parentElement
    }
    return null
  }

  /**
   * 折叠 / 展开某一天：
   * - 折叠前先收起该组内的左滑菜单，避免行被卸载后残留半开状态；
   * - 组头已滚到视口上方时，用下一个分组的位移做滚动补偿，防止正在看的内容整体上跳；
   * - 组头可见时不做补偿：此时下方内容本来就该往上收。
   */
  const onToggleReceivedDay = async (day: ReceivedDayGroup): Promise<void> => {
    if (isReceivedDayExpanded(day.date)) {
      day.orders.forEach((order) => cellRefs[order.id]?.close?.('right'))
    }
    const groupEl = receivedListEl.value?.querySelector<HTMLElement>(`[data-day="${day.date}"]`) || null
    const anchor = (groupEl?.nextElementSibling as HTMLElement | null) || null
    const scroller = findScrollParent(groupEl)
    const headerTop = groupEl?.getBoundingClientRect().top ?? 0
    const before = anchor?.getBoundingClientRect().top ?? 0

    toggleReceivedDay(day.date)
    await nextTick()
    measureCurrentRows()

    const after = anchor?.getBoundingClientRect().top ?? 0
    const delta = after - before
    if (scroller && anchor && delta !== 0 && headerTop < 0) {
      scroller.scrollTop += delta
    }
  }

  // ============ 日历按天单量：按月窗口按需拉取（服务端聚合，前端不拉明细） ============
  /** 当前页签日期筛选的名称：待收单=交单日期，已收单=收单日期（与角标归日口径一致） */
  const dateFilterLabel = computed(() => (activeTab.value === 'received' ? '收单日期' : '交单日期'))

  /** 已取回的日期单量：YYYY-MM-DD → 单量；0 单日期不会写入 */
  const calendarCounts = ref<Record<string, number>>({})
  /** 本次打开日历已请求过的「页签 + 月份」：同月只拉一次，失败后允许重试 */
  const calendarRequestedKeys = new Set<string>()

  /** 某个月的自然日闭区间（月初 ~ 月末） */
  const calendarMonthRange = (date: Date): { start: string; end: string } => ({
    start: formatLocalDate(new Date(date.getFullYear(), date.getMonth(), 1)),
    end: formatLocalDate(new Date(date.getFullYear(), date.getMonth() + 1, 0)),
  })

  /**
   * 拉取某个月的按天单量。
   * 服务端按月窗口聚合（跨度上限 92 天）并只返回有单的日期，
   * 日历滚动到哪个月才拉哪个月，绝不会为了角标把明细逐日拉下来。
   */
  const loadCalendarMonth = async (date: Date): Promise<void> => {
    const tab = activeTab.value
    if (tab === 'unsubmitted') return
    const { start, end } = calendarMonthRange(date)
    const key = `${tab}:${start}`
    if (calendarRequestedKeys.has(key)) return
    calendarRequestedKeys.add(key)
    try {
      const res = await get<{ days: Array<{ date: string; count: number }> }>(
        '/user/orders/submission-calendar',
        { tab, start, end }
      )
      const days = res.data?.days || []
      if (days.length === 0) return
      calendarCounts.value = {
        ...calendarCounts.value,
        ...Object.fromEntries(days.filter(day => day.count > 0).map(day => [day.date, day.count])),
      }
    } catch (error) {
      // 统计失败不影响日期筛选本身：移除标记，下次滚到该月再试
      calendarRequestedKeys.delete(key)
      logger.warn('[交单中心] 日历单量获取失败:', error)
    }
  }

  // 打开日历即重置并拉取默认月份（已选区间起始日所在月或今天），保证角标是当前页签的最新数据
  watch(showDatePopup, (open) => {
    if (!open) return
    calendarCounts.value = {}
    calendarRequestedKeys.clear()
    void loadCalendarMonth(calendarDefaultDate.value?.[0] ?? new Date())
  })

  /** 日历滚动到新的月份：按需补拉该月 */
  const onCalendarMonthShow = (payload: { date: Date }): void => {
    void loadCalendarMonth(payload.date)
  }

  /** 日期下方角标：有单才写数字，0 单日期保持原样（不显示 0） */
  const calendarDayFormatter = (day: CalendarDayItem): CalendarDayItem => {
    if (!day.date || day.type === 'disabled') return day
    const count = calendarCounts.value[formatLocalDate(day.date)]
    if (!count) return day
    return { ...day, bottomInfo: String(count), className: 'calendar-day--has-orders' }
  }

  // 底部交单操作栏：仅待交单页签且有分组时出现，页面只为它预留底部高度
  const showSubmitBar = computed(() =>
    activeTab.value === 'unsubmitted' && unsubmittedGroups.value.length > 0
  )

  // 待收单底部撤销栏常驻：无数据时按钮置灰，明确告知「当前没有可撤销的单」
  const revokeDisabled = computed(() =>
    revoking.value || pendingReceiptState.loading || pendingReceiptState.list.length === 0
  )

  const onRevokeAll = (): void => {
    void revokeAllPendingReceipt()
  }

  // ============ 数据汇总栏 ============
  // 仅待收单 / 已收单显示：待交单没有交单时间、不参与日期筛选，整栏隐藏，
  // 列表随 v-if 自动向上对齐，不留空白。
  // 待收单 / 已收单的 total 由服务端按当前日期条件返回，天然带筛选口径。
  // 首屏加载中或加载失败时隐藏汇总栏，避免与面板内的加载 / 重试占位重复。
  const filterSummary = computed(() => {
    if (activeTab.value === 'unsubmitted') return { visible: false, total: 0 }
    const state = activeTab.value === 'pendingReceipt' ? pendingReceiptState : receivedState
    const busy = state.loading && state.list.length === 0
    return { visible: !busy && !state.error, total: state.total }
  })

  // 页签胶囊：数字已上提到顶部统计标签，这里只保留文案，避免同一屏出现两组相同数字
  const tabCategories = computed(() => [
    { id: 'unsubmitted', name: '待交单', value: 'unsubmitted' },
    { id: 'pendingReceipt', name: '待收单', value: 'pendingReceipt' },
    { id: 'received', name: '已收单', value: 'received' },
  ])

  // 顶部统计标签：与页签切换共用同一份 summary，点击即切页签
  const tabStats = computed<MastStatItem[]>(() => [
    { key: 'unsubmitted', label: '待交单', value: summary.unsubmitted },
    { key: 'pendingReceipt', label: '待收单', value: summary.pendingReceipt },
    { key: 'received', label: '已收单', value: summary.received },
  ])

  // CategoryList 抛出的是字符串 id，这里收敛到页签联合类型
  const onSelectTab = (id: string) => {
    selectTab(id as 'unsubmitted' | 'pendingReceipt' | 'received')
  }

  // ============ 桌面端宽屏：鼠标没有滑动手势，行内直接给同一组操作按钮 ============
  // 同时要求宽屏 + 精细指针（鼠标/触控板）：触屏平板即便宽屏也保留左滑
  const DESKTOP_POINTER_QUERY = '(min-width: 768px) and (hover: hover) and (pointer: fine)'
  const isDesktopPointer = ref(false)
  let desktopPointerQuery: MediaQueryList | null = null

  const syncDesktopPointer = (event?: MediaQueryListEvent): void => {
    isDesktopPointer.value = event ? event.matches : desktopPointerQuery?.matches === true
  }

  // ============ 左滑操作（与佣金页同一套 useSwipeRow 手势） ============
  const {
    registerCell,
    unregisterCell,
    isActive: isSwipeActive,
    isRowDragging,
    isRowOpen,
    handleOpen: handleSwipeOpen,
    handleClose: handleRowClose,
    handleTouchStart: handleSwipeTouchStart,
    handleTouchMove: handleSwipeTouchMove,
    handleTouchEnd: handleSwipeTouchEnd,
    handleRowKeydown,
    handleEdgeTouchCapture,
    swipeRowAttrs,
    swipeToggleAttrs,
    swipeActionsAttrs,
    toggleRow,
    reset: resetSwipeRows,
    actionWidth,
    actionWidthLong,
    styleVars: swipeVars,
    threshold: swipeThreshold,
  } = useSwipeRow()

  const cellRefs: Record<string, SwipeCellInstance> = {}

  const onCellRef = (id: string, cell: unknown): void => {
    const instance = cell as SwipeCellInstance | null
    if (instance && typeof instance.open === 'function') {
      cellRefs[id] = instance
      registerCell(id, instance)
      return
    }
    delete cellRefs[id]
    unregisterCell(id)
  }

  /** 行操作区当前状态：决定按钮集合与兜底宽度 */
  const confirmingIds = ref<string[]>([])
  const fundInputIds = ref<string[]>([])
  const remarkInputIds = ref<string[]>([])
  const submittingFundIds = ref<string[]>([])
  const savingRemarkIds = ref<string[]>([])
  /** 正在切换操作区按钮集合的行：close 事件不清除刚设置的状态 */
  const switchingIds = ref<string[]>([])

  const dropId = (list: { value: string[] }, id: string): void => {
    const index = list.value.indexOf(id)
    if (index > -1) list.value.splice(index, 1)
  }

  const actionPhase = (order: Order): SwipeActionPhase => {
    if (confirmingIds.value.includes(order.id)) return 'confirm'
    if (fundInputIds.value.includes(order.id)) return 'fund'
    if (remarkInputIds.value.includes(order.id)) return 'remark'
    return 'normal'
  }

  // 操作区宽度：只在按钮集合变化后测量一次并缓存，滑动中不读写布局
  const {
    refFor: getActionsRef,
    get: getCachedActionWidth,
    measure: measureActionWidth,
    measureAll: measureActionWidths,
    clear: clearActionWidths,
  } = useSwipeActionWidth()

  /**
   * 各页签可用的左滑入口：
   * - 已交单（待收单）服务端只允许改资金号（status='pending' 才可写，撤回前仍属待审核），
   *   券商备注与删除在该状态下不提供服务，菜单里不再展示；
   * - 已收单为只读对账记录，备注/资金号/删除都会被状态校验拦截，两端都不再展示；
   * - 券商备注只针对复合码订单（作为子任务备注），非复合码订单不展示该入口。
   */
  const swipeActionsFor = (order: Order): SwipeActionKey[] => {
    if (activeTab.value === 'pendingReceipt') return ['fund']
    if (activeTab.value === 'received') return []
    return order.isCompoundCode === true ? ['remark', 'fund', 'delete'] : ['fund', 'delete']
  }

  /** 该行是否有可用操作：没有时左滑菜单、行内按钮与隐藏展开控件都不渲染 */
  const hasRowActions = (order: Order): boolean => swipeActionsFor(order).length > 0

  const baseSwipeWidth = (order: Order): number => {
    const phase = actionPhase(order)
    if (phase === 'confirm') return 200
    if (phase === 'fund' || phase === 'remark') return 240
    const actionCount = swipeActionsFor(order).length
    // 没有可用操作（已收单只读）：菜单宽度 0，左滑不会露出空菜单
    if (actionCount === 0) return 0
    // 入口宽度：长文案按钮「提交资金号」+ 常规按钮
    return actionWidthLong + actionWidth * (actionCount - 1)
  }

  /** 宽度缓存签名：状态或入口集合变化都要重新测量 */
  const swipeSignature = (order: Order): string =>
    `${actionPhase(order)}:${swipeActionsFor(order).join(',')}`

  const getSwipeWidth = (order: Order): number =>
    getCachedActionWidth(order.id, swipeSignature(order), baseSwipeWidth(order))

  const findOrder = (id: string): Order | undefined =>
    unsubmittedOrders.value.find(item => item.id === id) ||
    pendingReceiptState.list.find(item => item.id === id) ||
    receivedState.list.find(item => item.id === id)

  const currentRows = (): Array<{ id: string; signature: string }> => {
    const list = activeTab.value === 'unsubmitted'
      ? unsubmittedOrders.value
      : activeTab.value === 'pendingReceipt'
        ? pendingReceiptState.list
        : receivedState.list
    return list.map(order => ({ id: order.id, signature: swipeSignature(order) }))
  }

  const measureCurrentRows = (): void => {
    void nextTick(() => measureActionWidths(currentRows()))
  }

  onMounted(() => {
    measureCurrentRows()
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    desktopPointerQuery = window.matchMedia(DESKTOP_POINTER_QUERY)
    syncDesktopPointer()
    desktopPointerQuery.addEventListener?.('change', syncDesktopPointer)
  })

  // 数据替换 / 切页签 / 分组展开后按钮集合都变了，统一重新测量
  watch(
    () => [activeTab.value, unsubmittedOrders.value, pendingReceiptState.list, receivedState.list],
    measureCurrentRows
  )

  const onToggleGroupExpand = (tab: 'unsubmitted' | 'pendingReceipt', key: string): void => {
    toggleGroupExpand(tab, key)
    measureCurrentRows()
  }

  onBeforeUnmount(() => {
    desktopPointerQuery?.removeEventListener?.('change', syncDesktopPointer)
    desktopPointerQuery = null
    clearActionWidths()
  })

  // 侧拉菜单关闭：复位该行的二次操作状态，并回到普通按钮集合的宽度
  const handleSwipeClose = (id: string): void => {
    handleRowClose(id)
    if (switchingIds.value.includes(id)) return
    dropId(confirmingIds, id)
    dropId(fundInputIds, id)
    dropId(remarkInputIds, id)
    const order = findOrder(id)
    if (order) {
      void nextTick(() => measureActionWidth(id, swipeSignature(order)))
    }
  }

  /** 切换操作区状态：先渲染新按钮集合并测量，再让仍展开的行平移到正确位置 */
  const switchActionPhase = async (id: string, apply: () => void): Promise<void> => {
    switchingIds.value.push(id)
    apply()
    await nextTick()
    const order = findOrder(id)
    if (order) measureActionWidth(id, swipeSignature(order))
    await nextTick()
    // 桌面端按钮就在行内，不再平移左滑菜单，避免同一操作出现两份输入框
    if (!isDesktopPointer.value) cellRefs[id]?.open?.('right')
    dropId(switchingIds, id)
  }

  /** 券商备注：已收单后禁止修改，其余非待审核状态按服务端约束提示 */
  const openRemarkInput = (order: Order): void => {
    if (order.received) {
      showToast('已收单，不可修改券商备注')
      return
    }
    if (!canSubmitFundAccount(order.status)) {
      showToast('仅待审核订单可修改券商备注')
      return
    }
    void switchActionPhase(order.id, () => {
      if (!remarkInputIds.value.includes(order.id)) remarkInputIds.value.push(order.id)
    })
  }

  /** 提交资金号：仅待审核状态可改 */
  const openFundInput = (order: Order): void => {
    if (!canSubmitFundAccount(order.status)) {
      showToast('仅待审核订单可修改资金号')
      return
    }
    void switchActionPhase(order.id, () => {
      if (!fundInputIds.value.includes(order.id)) fundInputIds.value.push(order.id)
    })
  }

  /** 删除：待审核状态两步确认，其余状态直接提示 */
  const openDeleteConfirm = (order: Order): void => {
    if (!canDeleteOrder(order.status)) {
      showToast('仅支持删除待审核状态的订单')
      return
    }
    void switchActionPhase(order.id, () => {
      if (!confirmingIds.value.includes(order.id)) confirmingIds.value.push(order.id)
    })
  }

  const confirmDelete = async (order: Order): Promise<void> => {
    const ok = await deleteOrderAndSync(order)
    if (ok) dropId(confirmingIds, order.id)
  }

  const onSubmitFund = async (order: Order, value: string): Promise<void> => {
    if (submittingFundIds.value.includes(order.id)) return
    const fundAccount = value.trim()
    if (!fundAccount) {
      showToast('请输入资金号')
      return
    }
    submittingFundIds.value.push(order.id)
    try {
      const ok = await submitFundAccountForOrder(order, fundAccount)
      if (!ok) return
      dropId(fundInputIds, order.id)
      await nextTick()
      measureActionWidth(order.id, swipeSignature(order))
      if (isRowOpen(order.id)) {
        await nextTick()
        cellRefs[order.id]?.open?.('right')
      }
    } finally {
      dropId(submittingFundIds, order.id)
    }
  }

  const onSaveRemark = async (order: Order, value: string): Promise<void> => {
    if (savingRemarkIds.value.includes(order.id)) return
    const remark = value.trim()
    savingRemarkIds.value.push(order.id)
    try {
      const ok = await saveOrderRemark(order, remark)
      if (!ok) return
      dropId(remarkInputIds, order.id)
      await nextTick()
      measureActionWidth(order.id, swipeSignature(order))
      if (isRowOpen(order.id)) {
        await nextTick()
        cellRefs[order.id]?.open?.('right')
      }
    } finally {
      dropId(savingRemarkIds, order.id)
    }
  }

  // ============ 一键交单：复合码未填券商备注时先提示左滑填写 ============
  /** 是否已提示过未填券商备注：为 true 时给对应行加红框，填好后自动消失 */
  const remarkWarning = ref(false)

  /** 本次待交单中未填券商备注、且仍处于「已选中」的复合码订单 */
  const needsRemark = (order: Order): boolean =>
    remarkWarning.value &&
    order.isCompoundCode === true &&
    !(order.remark || '').trim() &&
    !isExcluded(order.id)

  watch(
    () => compoundOrdersMissingRemark.value.length,
    (count) => {
      if (count === 0) remarkWarning.value = false
    }
  )

  const onSubmitAll = async (): Promise<void> => {
    const missing = compoundOrdersMissingRemark.value
    if (missing.length > 0) {
      // 先标红再弹窗：弹窗背后的数据行能看到哪几单需要处理
      remarkWarning.value = true
      try {
        await showConfirmDialog({
          title: '券商备注未填写',
          message: `${missing.length} 单未填写券商备注，请左滑填写或者先排除上述订单后续交单群单独交`,
          confirmButtonText: '去填写',
          cancelButtonText: '排除',
        })
        // 「去填写」：关闭弹窗即可，订单保持「已选中」和红框，引导左滑填写
        return
      } catch {
        // 「排除」：从「已选中」切到「已排除」，红框与提示状态随之消失，后续可去交单群单独交
        excludeOrders(missing.map(order => order.id))
        showToast(`已排除 ${missing.length} 单，请前往交单群单独交`)
        return
      }
    }
    remarkWarning.value = false
    await submitAll()
  }

  // 切页签时复位左滑与提示状态，避免残留上一页签的展开行/红框
  watch(activeTab, () => {
    resetSwipeRows()
    // 已收单筛选面板只在已收单页签有意义：切页签时收起，避免浮在其它页签上
    showFilterSheet.value = false
    confirmingIds.value = []
    fundInputIds.value = []
    remarkInputIds.value = []
    submittingFundIds.value = []
    savingRemarkIds.value = []
    remarkWarning.value = false
    clearActionWidths()
    measureCurrentRows()
  })

  return {
    showDatePopup,
    todayStr,
    yesterdayStr,
    calendarDefaultDate,
    calendarMinDate,
    calendarMaxDate,
    onDateConfirm,
    showFilterSheet,
    onApplyFilter,
    receivedDayTitle,
    receivedDayPanelId,
    rejectReasonText,
    receivedListEl,
    onToggleReceivedDay,
    dateFilterLabel,
    onCalendarMonthShow,
    calendarDayFormatter,
    showSubmitBar,
    revokeDisabled,
    onRevokeAll,
    filterSummary,
    tabCategories,
    tabStats,
    onSelectTab,
    isDesktopPointer,
    onCellRef,
    submittingFundIds,
    savingRemarkIds,
    actionPhase,
    swipeActionsFor,
    hasRowActions,
    getSwipeWidth,
    onToggleGroupExpand,
    handleSwipeClose,
    openRemarkInput,
    openFundInput,
    openDeleteConfirm,
    confirmDelete,
    onSubmitFund,
    onSaveRemark,
    needsRemark,
    onSubmitAll,
    activeTab,
    refreshing,
    unsubmittedOrders,
    unsubmittedLoading,
    unsubmittedError,
    unsubmittedGroups,
    selectedCount,
    submitting,
    isExcluded,
    toggleExclude,
    isGroupExpanded,
    groupSelectedCount,
    groupBy,
    setGroupBy,
    unsubmittedTruncated,
    pendingReceiptState,
    pendingReceiptGroups,
    pendingReceiptTruncated,
    receivedState,
    receivedKeyword,
    setReceivedKeyword,
    RECEIVED_DAYS_PER_PAGE,
    isReceivedDayExpanded,
    receivedAllCollapsed,
    submittedStartDate,
    submittedEndDate,
    dateRangeText,
    setSubmittedDate,
    filterStatus,
    filterSubmitted,
    filterCount,
    filterText,
    hasActiveFilters,
    clearFilters,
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
    revoking,
    refreshData,
    retryCurrent,
    isSwipeActive,
    isRowDragging,
    handleSwipeOpen,
    handleSwipeTouchStart,
    handleSwipeTouchMove,
    handleSwipeTouchEnd,
    handleRowKeydown,
    handleEdgeTouchCapture,
    swipeRowAttrs,
    swipeToggleAttrs,
    swipeActionsAttrs,
    toggleRow,
    swipeVars,
    swipeThreshold,
    getActionsRef,
    SUBMISSION_USAGE_GUIDE,
    formatMoney,
    formatTime,
    maskPhone,
    statusType,
    statusLabel,
  }
}
