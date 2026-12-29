import { logger } from '@promo/shared/utils/logger'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { ref, reactive, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { get, put } from '@promo/shared/utils/request'
import { getManagerId, toOrderListStatusParam } from '../utils'
import { fetchCandidates } from '../../settlement/api'
import type { Order, OrderStats, PaginatedResponse } from '@promo/shared/types'

/**
 * 佣金管理页：筛选、分页、统计与订单审核/添加待发放操作逻辑
 */
export function useCommissionList() {
  // 加载状态
  const loading = ref(false)

  // 筛选状态
  const filterStatus = ref('')
  // 关键词
  const filterKeyword = ref('')
  // 审核日期范围（YYYY-MM-DD，选同一天即单日）
  const filterReviewDateRange = ref<string[] | null>(null)
  // 做单日期范围（订单 createdAt，YYYY-MM-DD，选同一天即单日）
  const filterCreatedDateRange = ref<string[] | null>(null)
  // 只看重单（服务端筛选）
  const filterOnlyDuplicate = ref(false)

  // 列表排序：默认由服务端按做单时间倒序；userName 时按客户姓名（姓名 + 手机号 + id）排序
  const sortBy = ref<'' | 'userName'>('')
  const sortOrder = ref<'' | 'asc' | 'desc'>('')

  // 分页数据
  const pagination = reactive({
    page: 1,
    pageSize: 10,
    total: 0
  })

  // 统计数据
  const stats = reactive({
    total: 0,
    pending: 0,
    approved: 0,
    pendingPayment: 0,
    settled: 0,
    rejected: 0
  })

  // 表格数据
  const tableData = ref<Order[]>([])
  // 列表加载失败提示（移动端在列表区域展示并提供重试）
  const loadError = ref('')

  // 获取统计数据
  const fetchStats = async () => {
    try {
      const res = await get<OrderStats>('/orders/stats', {
        managerId: getManagerId() || undefined,
      })
      if (res.data) {
        stats.total = res.data.total || 0
        stats.pending = res.data.pending || 0
        stats.approved = res.data.approved || 0
        stats.pendingPayment = res.data.pendingPayment || 0
        stats.settled = res.data.settled || 0
        stats.rejected = res.data.rejected || 0
      }
    } catch (error) {
      logger.error('获取统计数据失败:', error)
    }
    // 「待发放」角标与点击后的列表同源：直接取结算候选接口 total
    try {
      const candidates = await fetchCandidates({ page: 1, pageSize: 1 })
      stats.pendingPayment = Number(candidates.total) || 0
    } catch (error) {
      logger.error('获取待结算候选统计失败:', error)
    }
  }

  // 获取订单列表；成功后校验页码是否越界并回退到最后一个有效页
  const fetchData = async (): Promise<boolean> => {
    loading.value = true
    try {
      const res = await get<PaginatedResponse<Order>>('/orders', {
        page: pagination.page,
        pageSize: pagination.pageSize,
        managerId: getManagerId() || undefined,
        status: toOrderListStatusParam(filterStatus.value),
        keyword: filterKeyword.value || undefined,
        reviewedStartDate: filterReviewDateRange.value?.[0],
        reviewedEndDate: filterReviewDateRange.value?.[1],
        createdStartDate: filterCreatedDateRange.value?.[0],
        createdEndDate: filterCreatedDateRange.value?.[1],
        onlyDuplicate: filterOnlyDuplicate.value || undefined,
        orderBy: sortBy.value || undefined,
        sortOrder: sortBy.value ? sortOrder.value || undefined : undefined,
      })
      if (res.data) {
        const { list, total } = res.data
        tableData.value = list || []
        pagination.total = total || 0
        loadError.value = ''
        // 审核/驳回后末页可能变空，页码越界时回退到最后一个有效页
        const lastPage = Math.max(1, Math.ceil(pagination.total / pagination.pageSize))
        if (pagination.page > lastPage) {
          pagination.page = lastPage
          // 必须等待内层请求完成，否则外层 finally 会提前把 loading 置回 false
          await fetchData()
        }
      }
      return true
    } catch (error) {
      loadError.value = getErrorMessage(error, '获取订单列表失败，请检查网络后重试')
      ElMessage.error(loadError.value)
      return false
    } finally {
      loading.value = false
    }
  }

  // 筛选条件变化后从第一页重新请求（避免停留在旧页码导致空页）
  const handleFilterChange = () => {
    pagination.page = 1
    fetchData()
  }

  // 切换每页条数后回到第一页，并按新 pageSize 重新拉取列表与总数
  const handlePageSizeChange = () => {
    pagination.page = 1
    fetchData()
  }

  // 表头/移动端排序入口：ascending → descending → null（null 即恢复做单时间倒序）
  const handleSortChange = (payload: { prop: string; order: 'ascending' | 'descending' | null }) => {
    const nextOrder = payload.order === 'ascending' ? 'asc' : payload.order === 'descending' ? 'desc' : ''
    if (payload.prop !== 'userName' || !nextOrder) {
      if (!sortBy.value) return
      sortBy.value = ''
      sortOrder.value = ''
    } else {
      if (sortBy.value === 'userName' && sortOrder.value === nextOrder) return
      sortBy.value = 'userName'
      sortOrder.value = nextOrder
    }
    // 排序键变化后页码必须归零，否则会停在旧排序下的页码造成错页
    pagination.page = 1
    fetchData()
  }

  // 重置筛选
  const handleReset = () => {
    filterStatus.value = ''
    filterKeyword.value = ''
    filterReviewDateRange.value = null
    filterCreatedDateRange.value = null
    filterOnlyDuplicate.value = false
    pagination.page = 1
    fetchData()
  }

  // 审核通过；返回是否成功，供统计明细弹窗决定是否刷新当前页
  const handleApprove = async (row: Order): Promise<boolean> => {
    const statusLabels: Record<string, string> = {
      approved: '已通过',
      pending_payment: '待发放',
      settled: '已发放',
    }
    const submitApprove = async (force = false) => {
      await put(`/orders/${row.id}/review`, { action: 'approve', ...(force ? { force: true } : {}) })
    }
    try {
      await ElMessageBox.confirm(
        `确认「${row.productName}」记录有效，发放记录 ¥${row.productPrice}？`,
        '审核确认',
        { confirmButtonText: '通过', cancelButtonText: '取消', type: 'success' }
      )

      try {
        await submitApprove()
      } catch (error) {
        const err = error as Error & {
          code?: number
          data?: { conflict?: { id?: string; userName?: string; productName?: string; optionLabel?: string; productPrice?: number; status?: string; createdAt?: string; remark?: string } }
        }
        // M1：同客户同产品已有在流程订单时，由人工二次确认后强制通过
        if (err.code !== 409 || !err.data?.conflict) throw error
        const conflict = err.data.conflict
        // 判重含选项与复合码券商备注：提示里带上，便于经理核对是哪条任务重复
        const taskParts = [
          conflict.optionLabel ? `选项：${conflict.optionLabel}` : '',
          conflict.remark ? `券商备注：${conflict.remark}` : '',
        ].filter(Boolean)
        const taskText = taskParts.length ? `（${taskParts.join(' / ')}）` : ''
        await ElMessageBox.confirm(
          `客户「${conflict.userName || '未知'}」已有同产品订单${taskText}：${conflict.productName || ''} · ¥${conflict.productPrice || 0} · ${statusLabels[conflict.status || ''] || conflict.status || ''}${conflict.createdAt ? `（${conflict.createdAt}）` : ''}。是否仍要审核通过？`,
          '同客户同产品提醒',
          { confirmButtonText: '仍要通过', cancelButtonText: '取消', type: 'warning' }
        )
        await submitApprove(true)
      }

      ElMessage.success('已确认记录有效，记录待发放')
      fetchStats()
      fetchData()
      return true
    } catch (error) {
      if (error !== 'cancel') {
        const message = getErrorMessage(error, '')
        if (message) {
          ElMessage.error(message)
        }
      }
      return false
    }
  }

  // 驳回申请；返回是否成功，供统计明细弹窗决定是否刷新当前页
  const handleReject = async (row: Order): Promise<boolean> => {
    try {
      const { value: reason } = await ElMessageBox.prompt(
        '请输入驳回原因',
        '驳回确认',
        {
          confirmButtonText: '确定驳回',
          cancelButtonText: '取消',
          type: 'warning',
          inputPlaceholder: '请输入驳回原因',
          inputValidator: (val) => {
            if (!val || !val.trim()) return '请输入驳回原因'
            return true
          }
        }
      )
      await put(`/orders/${row.id}/review`, { action: 'reject', reason })
      ElMessage.success('已驳回，库存已退回')
      fetchStats()
      fetchData()
      return true
    } catch (error) {
      if (error !== 'cancel') {
        const message = getErrorMessage(error, '')
        if (message) {
          ElMessage.error(message)
        }
      }
      return false
    }
  }

  // 添加到待付款
  const handleAddToPayment = async (row: Order) => {
    try {
      await ElMessageBox.confirm(
        `确认将「${row.productName}」添加到待发放列表？`,
        '添加到待发放',
        { confirmButtonText: '确定', cancelButtonText: '取消', type: 'info' }
      )
      await put(`/orders/${row.id}/settle`, { action: 'pending_payment' })
      ElMessage.success('已添加到待发放')
      fetchStats()
      fetchData()
    } catch (error) {
      if (error !== 'cancel') {
        const message = getErrorMessage(error, '')
        if (message) {
          ElMessage.error(message)
        }
      }
    }
  }

  onMounted(() => {
    fetchStats()
    fetchData()
  })

  return {
    loading,
    filterStatus,
    filterKeyword,
    filterReviewDateRange,
    filterCreatedDateRange,
    filterOnlyDuplicate,
    sortBy,
    sortOrder,
    pagination,
    stats,
    tableData,
    loadError,
    fetchStats,
    fetchData,
    handleFilterChange,
    handlePageSizeChange,
    handleSortChange,
    handleReset,
    handleApprove,
    handleReject,
    handleAddToPayment,
  }
}
