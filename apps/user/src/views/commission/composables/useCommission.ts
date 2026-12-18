import { logger } from '@promo/shared/utils/logger'
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import { showToast, showConfirmDialog } from 'vant'
import { get, post, del } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { getUserId } from '../utils'
import {
  buildCommissionListParams,
  countActiveFilters,
  hasActiveCommissionFilters,
  normalizeDateRange,
  type CommissionFilters,
  type SubmittedFilter,
} from '../query'
import { exportCommissionOrders } from '../exportOrders'
import type { Order, OrderStats } from '@promo/shared/types'

/** 关键字输入防抖：避免逐字符请求，与交单中心搜索同一口径 */
const KEYWORD_DEBOUNCE_MS = 300

/**
 * 佣金页：概览统计、订单分页加载、回收站的数据获取与业务逻辑
 */
export function useCommission() {
  // 当前激活的 Tab
  const activeTab = ref('all')

  // 加载状态
  const loading = ref(false)

  // 订单加载失败状态：用于呈现可重试的错误态，避免被误认为「暂无记录」
  const loadError = ref(false)

  // 下拉刷新状态
  const refreshing = ref(false)

  // 分页：每页 10 条，切页时整页替换（不再滚动追加）
  const pageSize = 10
  const page = ref(1)
  const total = ref(0)
  const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))

  // 佣金概览数据
  const overview = reactive({
    total: 0,
    pending: 0,
    approved: 0,
    pendingPayment: 0,
    settled: 0,
    settledAmount: 0,
    rejected: 0
  })

  // 订单记录
  const records = ref<Order[]>([])

  // ============ 检索条件（列表与导出共用同一套参数口径） ============
  // 结算状态复用 activeTab（吸顶胶囊），这里维护关键字 / 做单日期范围 / 交单状态
  const keyword = ref('')
  const createdStartDate = ref('')
  const createdEndDate = ref('')
  const submittedFilter = ref<SubmittedFilter>('all')

  // 关键字输入防抖定时器
  let keywordTimer: ReturnType<typeof setTimeout> | null = null

  /** 当前生效的检索条件快照：列表、摘要与导出共用同一份条件 */
  const currentFilters = (): CommissionFilters => ({
    keyword: keyword.value,
    // activeTab 即结算状态（由筛选面板写入），取值始终来自 COMMISSION_STATUS_OPTIONS
    status: activeTab.value as CommissionFilters['status'],
    createdStartDate: createdStartDate.value,
    createdEndDate: createdEndDate.value,
    submitted: submittedFilter.value,
  })

  // 含结算状态的完整条件：用于空态文案判断
  const hasActiveFilters = computed(() => hasActiveCommissionFilters(currentFilters()))
  // 面板内可设置的条件数量：用于「筛选」按钮角标（结算状态也计入）
  const filterCount = computed(() => countActiveFilters(currentFilters()))

  // 请求序号：切换 Tab/下拉刷新/重新初始化时自增，用于丢弃过期响应
  let querySeq = 0

  // 进行中的订单请求数量：分页追加时若有请求未完成则忽略，避免重复请求叠加
  let inFlightCount = 0

  // 回收站相关
  const showRecycleBin = ref(false)
  const deletedOrders = ref<Order[]>([])
  // 批量永久删除进行中：弹窗据此禁用重复提交并展示 loading
  const batchPurging = ref(false)

  // O9：统计结果短时缓存，避免 keep-alive 激活/刷新时与订单列表重复请求
  const STATS_CACHE_TTL_MS = 10_000
  let statsCache: { key: string; at: number; data: OrderStats } | null = null

  const getStatsScopeKey = () => `u:${getUserId()}`

  // 加载统计数据；force=true 时跳过短时缓存（下拉刷新/数据变更后）
  const loadStats = async (force = false): Promise<boolean> => {
    const scopeKey = getStatsScopeKey()
    if (!force && statsCache && statsCache.key === scopeKey && Date.now() - statsCache.at < STATS_CACHE_TTL_MS) {
      applyStats(statsCache.data)
      return true
    }
    try {
      const params: {
        userId?: string
      } = {}
      params.userId = getUserId()
      const res = await get<OrderStats>('/orders/stats', params)
      if (res.data) {
        applyStats(res.data)
        statsCache = { key: scopeKey, at: Date.now(), data: res.data }
      }
      return true
    } catch (error) {
      logger.error('获取统计失败:', error)
      return false
    }
  }

  const applyStats = (data: OrderStats) => {
    overview.total = data.total || 0
    overview.pending = data.pending || 0
    overview.approved = data.approved || 0
    overview.pendingPayment = data.pendingPayment || 0
    overview.settled = data.settled || 0
    overview.settledAmount = data.settledAmount || 0
    overview.rejected = data.rejected || 0
  }

  // 加载订单记录（单页）
  // targetPage：要加载的页码，默认当前页；成功后就地替换列表并同步 total
  const loadRecords = async (targetPage = page.value): Promise<boolean> => {
    querySeq += 1
    const seq = querySeq
    loading.value = true
    inFlightCount += 1
    try {
      // 检索条件统一由 buildCommissionListParams 生成：与导出完全同源
      const params: Record<string, string | number> = buildCommissionListParams(
        currentFilters(),
        targetPage,
        pageSize
      )

      const userId = getUserId()
      if (userId) {
        params.userId = userId
      }

      const res = await get<{ list: Order[]; total: number }>('/orders', params)
      // 请求期间切换了 Tab/页码/刷新，丢弃过期响应
      if (seq !== querySeq) {
        return true
      }
      if (res.data) {
        records.value = res.data.list || []
        total.value = res.data.total || 0
        page.value = targetPage
        loadError.value = false
      }
      // 当前页因数据变化被清空（例如删除了本页最后一条）：回退到上一页
      if (records.value.length === 0 && targetPage > 1) {
        return loadRecords(targetPage - 1)
      }
      return true
    } catch (error) {
      // 过期请求的失败不打扰用户
      if (seq !== querySeq) {
        return true
      }
      logger.error('获取订单失败:', error)
      // 无任何数据时进入错误态，避免被误认为「暂无做单记录」
      if (records.value.length === 0) {
        loadError.value = true
      }
      return false
    } finally {
      inFlightCount -= 1
      if (inFlightCount === 0) {
        loading.value = false
      }
    }
  }

  // 切换页码：越界或与当前页相同则忽略
  const changePage = (target: number): Promise<boolean> => {
    if (target === page.value || target < 1 || target > pageCount.value) {
      return Promise.resolve(true)
    }
    return loadRecords(target)
  }

  // 打开回收站
  const openRecycleBin = async () => {
    await loadDeletedOrders()
    showRecycleBin.value = true
  }

  // 加载已删除订单
  const loadDeletedOrders = async () => {
    try {
      const res = await get<Order[]>('/user/orders/deleted', { userId: getUserId() })
      if (res.code === 0) {
        deletedOrders.value = res.data || []
      }
    } catch (error) {
      logger.error('获取已删除订单失败:', error)
    }
  }

  // 恢复订单
  const handleRestore = async (order: Order) => {
    if (!order) {
      showToast('请选择要恢复的订单')
      return
    }

    try {
      const res = await post(`/user/orders/${order.id}/restore`, { userId: getUserId() })
      if (res.code === 0) {
        showToast('恢复成功')
        // 从回收站移除
        const index = deletedOrders.value.findIndex(o => o.id === order.id)
        if (index > -1) {
          deletedOrders.value.splice(index, 1)
        }
        // 刷新订单列表（数据已变更，统计缓存一并失效）
        statsCache = null
        initData()
      } else {
        showToast(res.message || '恢复失败')
      }
    } catch (error) {
      logger.error('恢复订单失败:', error)
      showToast(getErrorMessage(error, '恢复失败'))
    }
  }

  // 永久删除订单（物理删除，不可恢复）
  const handlePurge = async (order: Order) => {
    if (!order) {
      return
    }

    try {
      await showConfirmDialog({
        title: '永久删除',
        message: '该订单将从数据库中彻底移除，且不可恢复。确定要永久删除吗？',
        confirmButtonText: '永久删除',
        cancelButtonText: '再想想'
      })
    } catch {
      return // 用户取消
    }

    try {
      const res = await del(`/user/orders/${order.id}/purge`)
      if (res.code === 0) {
        showToast('已永久删除')
        // 从回收站移除
        const index = deletedOrders.value.findIndex(o => o.id === order.id)
        if (index > -1) {
          deletedOrders.value.splice(index, 1)
        }
      } else {
        showToast(res.message || '删除失败')
      }
    } catch (error) {
      logger.error('永久删除订单失败:', error)
      showToast(getErrorMessage(error, '删除失败'))
    }
  }

  /**
   * 批量永久删除：逐单复用单条 purge 接口，服务端的归属校验 / 阻断判定 / 审计留痕全部沿用，
   * 不在前端另开口径，避免越权或绕过状态校验。前端只过滤服务端已判定可删的行。
   */
  const handleBatchPurge = async (orders: Order[]) => {
    const targets = (orders || []).filter(order => order && order.canPurge === true)
    if (targets.length === 0) {
      showToast('所选订单均不可永久删除')
      return
    }

    const skipped = (orders || []).length - targets.length
    try {
      await showConfirmDialog({
        title: '批量永久删除',
        message: skipped > 0
          ? `选中的 ${targets.length} 单将从数据库中彻底移除（另有 ${skipped} 单不可删除，已跳过），且不可恢复。确定继续吗？`
          : `选中的 ${targets.length} 单将从数据库中彻底移除，且不可恢复。确定继续吗？`,
        confirmButtonText: '永久删除',
        cancelButtonText: '再想想'
      })
    } catch {
      return // 用户取消
    }

    batchPurging.value = true
    let succeeded = 0
    const failed: Order[] = []
    try {
      // 串行执行：回收站单量有限，避免一次性并发打满接口，也便于逐单收集失败原因
      for (const order of targets) {
        try {
          const res = await del(`/user/orders/${order.id}/purge`)
          if (res.code === 0) {
            succeeded += 1
          } else {
            failed.push(order)
          }
        } catch (error) {
          logger.error('批量永久删除订单失败:', error)
          failed.push(order)
        }
      }

      // 以服务端回收站为准刷新：成功删除的消失，失败的（含状态已被并发改变的）仍在列表中
      await loadDeletedOrders()

      if (failed.length === 0) {
        showToast(`已永久删除 ${succeeded} 单`)
      } else {
        showToast(`已删除 ${succeeded} 单，${failed.length} 单删除失败，请刷新后重试`)
      }
    } finally {
      batchPurging.value = false
    }
  }

  const clearKeywordTimer = () => {
    if (keywordTimer) {
      clearTimeout(keywordTimer)
      keywordTimer = null
    }
  }

  // 检索条件变化：清空当前列表并回到第 1 页重新查询，避免残留上一条件的页码/总数
  const restartQuery = () => {
    // 条件已经落到状态里，取消待触发的防抖请求，避免紧接着再发一次重复查询
    clearKeywordTimer()
    page.value = 1
    records.value = []
    total.value = 0
    loadError.value = false
    loadRecords(1)
  }

  // 关键字输入：防抖后才请求，避免逐字符打接口
  const setKeyword = (value: string): void => {
    const next = typeof value === 'string' ? value : ''
    if (next === keyword.value) return
    keyword.value = next
    clearKeywordTimer()
    keywordTimer = setTimeout(() => {
      keywordTimer = null
      restartQuery()
    }, KEYWORD_DEBOUNCE_MS)
  }

  // 键盘「搜索」/清空按钮：跳过防抖立即查询
  const applyKeyword = (): void => {
    clearKeywordTimer()
    restartQuery()
  }

  /**
   * 应用筛选面板的条件（结算状态 + 做单日期范围 + 交单状态）：
   * 面板一次提交多个条件，合并后只发一次请求，避免连续多次翻页查询。
   */
  const applyFilters = (patch: {
    status?: CommissionFilters['status']
    createdStartDate?: string
    createdEndDate?: string
    submitted?: SubmittedFilter
  }): void => {
    const nextStatus = patch.status ?? (activeTab.value as CommissionFilters['status'])
    const [start, end] = normalizeDateRange(
      patch.createdStartDate ?? createdStartDate.value,
      patch.createdEndDate ?? createdEndDate.value
    )
    const nextSubmitted = patch.submitted ?? submittedFilter.value
    if (
      nextStatus === activeTab.value &&
      start === createdStartDate.value &&
      end === createdEndDate.value &&
      nextSubmitted === submittedFilter.value
    ) {
      return
    }
    activeTab.value = nextStatus
    createdStartDate.value = start
    createdEndDate.value = end
    submittedFilter.value = nextSubmitted
    restartQuery()
  }

  // 一键清空：关键字、做单日期、交单状态、结算状态全部复位后回到第 1 页
  const clearFilters = (): void => {
    clearKeywordTimer()
    keyword.value = ''
    createdStartDate.value = ''
    createdEndDate.value = ''
    submittedFilter.value = 'all'
    activeTab.value = 'all'
    restartQuery()
  }

  // 导出当前检索条件下的全量结果（不是当前页），失败/超限/无结果均给出提示
  const exporting = ref(false)
  const exportFilteredOrders = async (): Promise<void> => {
    if (exporting.value) return
    exporting.value = true
    try {
      const { count } = await exportCommissionOrders(currentFilters())
      if (count === 0) {
        showToast('当前筛选下没有可导出的记录')
        return
      }
      showToast(`已导出 ${count} 条记录`)
    } catch (error) {
      logger.error('导出佣金记录失败:', error)
      showToast(getErrorMessage(error, '导出失败，请稍后重试'))
    } finally {
      exporting.value = false
    }
  }

  // 初始化加载
  const initData = () => {
    page.value = 1
    records.value = []
    total.value = 0
    loadError.value = false
    loadStats()
    loadRecords(1)
  }

  // 加载失败后重试：重试当前页
  const retryLoad = async (): Promise<boolean> => {
    loadError.value = false
    return loadRecords(page.value)
  }

  // 下拉刷新：重新请求统计数据与第一页订单，失败时保留已展示的数据
  const refreshData = async () => {
    if (inFlightCount > 0) {
      refreshing.value = false
      return
    }
    // 本次刷新已带最新关键字，取消待触发的防抖请求，避免重复查询
    clearKeywordTimer()
    const [statsOk, recordsOk] = await Promise.all([loadStats(true), loadRecords(1)])
    if (!statsOk || !recordsOk) {
      showToast('刷新失败，请稍后重试')
    }
    refreshing.value = false
  }

  // 页面首次挂载时加载数据（当前路由未启用 keep-alive，无需 onActivated 兜底）
  onMounted(() => {
    initData()
  })

  // 卸载时清掉防抖定时器，避免离开页面后仍发起请求
  onUnmounted(() => {
    clearKeywordTimer()
  })

  return {
    activeTab,
    loading,
    loadError,
    refreshing,
    overview,
    records,
    page,
    pageSize,
    total,
    pageCount,
    showRecycleBin,
    handlePurge,
    handleBatchPurge,
    batchPurging,
    deletedOrders,
    loadRecords,
    changePage,
    retryLoad,
    refreshData,
    openRecycleBin,
    handleRestore,
    // 检索与导出
    keyword,
    createdStartDate,
    createdEndDate,
    submittedFilter,
    hasActiveFilters,
    filterCount,
    currentFilters,
    setKeyword,
    applyKeyword,
    applyFilters,
    clearFilters,
    exporting,
    exportFilteredOrders,
  }
}
