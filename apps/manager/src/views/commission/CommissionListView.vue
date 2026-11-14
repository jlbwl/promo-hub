<template>
  <div
    ref="pageRef"
    class="commission-list-page"
  >
    <!-- 移动端下拉刷新指示器（桌面端不触发） -->
    <PullRefreshHint
      :offset="pullOffset"
      :text="pullHint"
      :dragging="pullPulling"
      :refreshing="pullRefreshing"
    />

    <!-- 统计卡片 -->
    <StatCards
      :stats="stats"
      @select="openStatDetail"
      @payment="openPaymentDialog"
    />

    <!-- 筛选栏 -->
    <FilterBar
      v-model:keyword="filterKeyword"
      v-model:status="filterStatus"
      v-model:review-date-range="filterReviewDateRange"
      v-model:created-date-range="filterCreatedDateRange"
      v-model:only-duplicate="filterOnlyDuplicate"
      @change="handleFilterChange"
      @reset="handleReset"
    />

    <!-- 数据表格与分页 -->
    <OrderTable
      v-model:page="pagination.page"
      v-model:page-size="pagination.pageSize"
      :loading="loading"
      :data="tableData"
      :total="pagination.total"
      :only-duplicate="filterOnlyDuplicate"
      :load-error="loadError"
      @page-change="fetchData"
      @retry="fetchData"
      @approve="handleApprove"
      @reject="handleReject"
      @add-to-payment="handleAddToPayment"
    />

    <!-- 弹窗组 -->
    <PaymentDialog
      ref="paymentDialogRef"
      @success="refreshAll"
    />
    <StatDetailDialog ref="statDetailDialogRef" />
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import StatCards from './components/StatCards.vue'
import FilterBar from './components/FilterBar.vue'
import OrderTable from './components/OrderTable.vue'
import PaymentDialog from './components/PaymentDialog.vue'
import StatDetailDialog from './components/StatDetailDialog.vue'
import PullRefreshHint from '@/components/PullRefreshHint.vue'
import { usePullToRefresh } from '@/composables/usePullToRefresh'
import { useCommissionList } from './composables/useCommissionList'

const {
  loading,
  filterStatus,
  filterKeyword,
  filterReviewDateRange,
  filterCreatedDateRange,
  filterOnlyDuplicate,
  pagination,
  stats,
  tableData,
  loadError,
  fetchStats,
  fetchData,
  handleFilterChange,
  handleReset,
  handleApprove,
  handleReject,
  handleAddToPayment,
} = useCommissionList()

const paymentDialogRef = ref<{ open: () => void } | null>(null)
const statDetailDialogRef = ref<{ open: (status: string, title: string) => void } | null>(null)

const route = useRoute()
const router = useRouter()

// 仪表盘统计入口通过 query 带入状态筛选；只接受列表支持的状态值
const COMMISSION_STATUS_FILTERS = ['pending', 'approved', 'pending_payment', 'settled']

const applyRouteStatusFilter = () => {
  const queryStatus = typeof route.query.status === 'string' ? route.query.status : ''
  const next = COMMISSION_STATUS_FILTERS.includes(queryStatus) ? queryStatus : ''
  if (next === filterStatus.value) return false
  filterStatus.value = next
  return true
}

// 首次进入先套用 query，保证 composable 的 onMounted 首次请求就带上筛选
applyRouteStatusFilter()

// 直接改地址栏 query 时同步筛选并刷新
watch(() => route.query.status, () => {
  if (applyRouteStatusFilter()) handleFilterChange()
})

// 用户手动改状态筛选时同步到 URL，保证筛选可取消、刷新后仍与页面一致
watch(filterStatus, (status) => {
  const current = typeof route.query.status === 'string' ? route.query.status : ''
  if (status === current) return
  const query = { ...route.query }
  if (status) query.status = status
  else delete query.status
  router.replace({ path: route.path, query })
})

// 打开统计明细弹窗
const openStatDetail = (status: string, title: string) => statDetailDialogRef.value?.open(status, title)

// 打开待发放结算弹窗
const openPaymentDialog = () => {
  if (stats.pendingPayment === 0) {
    ElMessage.info('暂无待付款订单')
    return
  }
  paymentDialogRef.value?.open()
}

// 订单变更（审核/发放）后统一刷新列表与统计
const refreshAll = () => {
  fetchStats()
  fetchData()
}

// 下拉刷新：保持当前页，仅重新拉取统计与列表（与产品列表行为一致）
const handleRefresh = async () => {
  await Promise.all([fetchData(), fetchStats()])
}

const pageRef = ref<HTMLElement | null>(null)
const {
  offset: pullOffset,
  pulling: pullPulling,
  refreshing: pullRefreshing,
  hintText: pullHint,
} = usePullToRefresh(handleRefresh, pageRef)
</script>
