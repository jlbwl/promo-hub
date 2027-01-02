import { logger } from '@promo/shared/utils/logger'
import { ref, reactive, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { get, getBlob } from '@promo/shared/utils/request'
import { formatDate } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { saveBlob } from '../utils'
import type { Manager, Order, OrderStats, PaginatedResponse } from '@promo/shared/types'

// 团队筛选选项：订单中 teamName 去重后的列表项
interface TeamOptionItem {
  teamName?: string
}

// /orders 列表查询参数
interface OrderQueryParams {
  page: number
  pageSize: number
  status?: string
  managerId?: string
  teamName?: string
  keyword?: string
  reviewedStartDate?: string
  reviewedEndDate?: string
}

/**
 * 佣金管理页：筛选、分页、统计与选项数据的获取逻辑
 */
export function useCommissionAdmin() {
  const loading = ref(false)
  // 订单列表是否加载失败：失败时展示失败态与重试入口
  const loadError = ref(false)
  const filterStatus = ref('')
  const filterManager = ref('')
  const filterTeam = ref('')
  const filterKeyword = ref('')
  // 审核日期范围（YYYY-MM-DD，选同一天即单日），独立于明细弹窗的结算/审核时间筛选
  const filterReviewDate = ref<string[] | null>(null)
  const pagination = reactive({ page: 1, pageSize: 10, total: 0 })
  const tableData = ref<Order[]>([])

  // 经理列表和团队筛选选项（来自订单中 teamName 去重）
  const managers = ref<Manager[]>([])
  const teamOptions = ref<{ key: string; label: string }[]>([])

  const stats = reactive({ total: 0, pending: 0, approved: 0, settled: 0, rejected: 0 })

  const fetchStats = async () => {
    try {
      const res = await get<OrderStats>('/orders/stats')
      if (res.data) Object.assign(stats, { total: res.data.total || 0, pending: res.data.pending || 0, approved: res.data.approved || 0, settled: res.data.settled || 0, rejected: res.data.rejected || 0 })
    } catch (e) { logger.error(e) }
  }

  // 获取经理列表
  const fetchManagers = async () => {
    try {
      // 佣金订单同时可能属于普通经理与团队放单，渠道映射和筛选必须包含两类账号
      const res = await get<Manager[]>('/managers', { accountType: 'all' })
      if (res.data) managers.value = res.data || []
    } catch (e) { logger.error(e) }
  }

  // 获取团队筛选选项：订单中 teamName 去重列表（订单冗余了用户信息，users 表不含访客单）
  const fetchTeamOptions = async () => {
    try {
      const res = await get<TeamOptionItem[]>('/orders/user-options')
      const list: TeamOptionItem[] = res.data || []
      const seen = new Set<string>()
      const options: { key: string; label: string }[] = []
      for (const o of list) {
        const team = (o.teamName || '').trim()
        if (!team || seen.has(team)) continue
        seen.add(team)
        options.push({ key: team, label: team })
      }
      teamOptions.value = options
    } catch (e) { logger.error(e) }
  }

  // 筛选条件转接口参数：列表与导出共用同一份，保证「看到的」与「导出的」一致
  const buildFilterParams = (): Omit<OrderQueryParams, 'page' | 'pageSize'> => {
    const params: Omit<OrderQueryParams, 'page' | 'pageSize'> = {}
    if (filterStatus.value) params.status = filterStatus.value
    if (filterManager.value) params.managerId = filterManager.value
    // 选项值即 teamName，按团队名称精确筛选
    if (filterTeam.value) params.teamName = filterTeam.value
    if (filterKeyword.value) params.keyword = filterKeyword.value
    // 审核日期按 reviewedAt 自然日闭区间过滤，仅日期范围完整时透传
    if (filterReviewDate.value?.length === 2) {
      params.reviewedStartDate = filterReviewDate.value[0]
      params.reviewedEndDate = filterReviewDate.value[1]
    }
    return params
  }

  const fetchData = async () => {
    loading.value = true
    loadError.value = false
    try {
      const params: OrderQueryParams = { page: pagination.page, pageSize: pagination.pageSize, ...buildFilterParams() }
      const res = await get<PaginatedResponse<Order>>('/orders', params)
      if (res.data) { tableData.value = res.data.list || []; pagination.total = res.data.total || 0 }
    } catch (e) { loadError.value = true; ElMessage.error(getErrorMessage(e, '获取失败')) }
    finally { loading.value = false }
  }

  const handleReset = () => { filterStatus.value = ''; filterManager.value = ''; filterTeam.value = ''; filterKeyword.value = ''; filterReviewDate.value = null; pagination.page = 1; fetchData() }

  // 订单删除后统一刷新列表、统计与团队选项
  const refreshAll = () => { fetchData(); fetchStats(); fetchTeamOptions() }

  // 一键导出：服务端流式 CSV，按当前筛选条件导出结果集（分页不影响导出范围）
  const exporting = ref(false)
  const exportAll = async () => {
    if (exporting.value) return
    exporting.value = true
    try {
      // 导出可能耗时较长，单独放宽超时，避免默认 30s 被中断
      const blob = await getBlob('/admin/orders/export', buildFilterParams(), { timeout: 120000 })
      saveBlob(blob, `佣金数据_${formatDate(new Date(), 'YYYY-MM-DD_HHmmss')}.csv`)
      ElMessage.success('导出完成')
    } catch (e) {
      ElMessage.error(getErrorMessage(e, '导出失败'))
    } finally {
      exporting.value = false
    }
  }

  onMounted(() => { fetchStats(); fetchData(); fetchManagers(); fetchTeamOptions() })

  return {
    loading,
    loadError,
    filterStatus,
    filterManager,
    filterTeam,
    filterKeyword,
    filterReviewDate,
    pagination,
    tableData,
    managers,
    teamOptions,
    stats,
    fetchManagers,
    fetchData,
    handleReset,
    refreshAll,
    exporting,
    exportAll,
  }
}
