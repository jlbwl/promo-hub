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

    <!-- AI 一键审单入口：截图识别 + 逐条匹配预览，操作者确认后才批量通过审核 -->
    <div class="audit-entry">
      <div class="audit-entry__text">
        <span class="audit-entry__title">AI 一键审单</span>
        <span class="audit-entry__desc">上传券商明细截图，自动识别并按「券商 + 客户 + 卡号」匹配本渠道佣金记录</span>
      </div>
      <el-button
        type="primary"
        :icon="MagicStick"
        @click="aiAuditDialogRef?.open()"
      >
        AI 一键审单
      </el-button>
    </div>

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

    <!-- 筛选结果数量：取自列表分页 total（同一套筛选口径），用于确认筛选是否生效 -->
    <div
      v-if="!loading || pagination.total > 0"
      class="filter-result-tip"
      :class="{ 'is-empty': hasActiveFilter && pagination.total === 0 }"
    >
      <template v-if="hasActiveFilter">
        <span v-if="pagination.total > 0">筛选结果 <strong>{{ pagination.total }}</strong> 条</span>
        <span v-else>筛选结果 0 条，当前筛选条件下没有订单</span>
      </template>
      <template v-else>
        <span>共 <strong>{{ pagination.total }}</strong> 条订单</span>
      </template>
    </div>

    <!-- 数据表格与分页 -->
    <OrderTable
      v-model:page="pagination.page"
      v-model:page-size="pagination.pageSize"
      :loading="loading"
      :data="tableData"
      :total="pagination.total"
      :only-duplicate="filterOnlyDuplicate"
      :sort-order="sortOrder"
      :load-error="loadError"
      @page-change="fetchData"
      @page-size-change="handlePageSizeChange"
      @sort-change="handleSortChange"
      @retry="fetchData"
      @approve="handleApprove"
      @reject="handleReject"
      @add-to-payment="handleAddToPayment"
      @show-merged="handleShowMerged"
    />

    <!-- 合并前原始记录（只读底账） -->
    <MergedOrdersDialog
      v-model="mergedDialogVisible"
      :order="mergedOrder"
    />

    <!-- 弹窗组 -->
    <PaymentDialog
      ref="paymentDialogRef"
      @success="refreshAll"
    />
    <AiAuditDialog
      ref="aiAuditDialogRef"
      @approved="refreshAll"
    />
    <StatDetailDialog
      ref="statDetailDialogRef"
      @approve="handleStatApprove"
      @reject="handleStatReject"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import StatCards from './components/StatCards.vue'
import FilterBar from './components/FilterBar.vue'
import OrderTable from './components/OrderTable.vue'
import PaymentDialog from './components/PaymentDialog.vue'
import StatDetailDialog from './components/StatDetailDialog.vue'
import MergedOrdersDialog from './components/MergedOrdersDialog.vue'
import AiAuditDialog from './components/AiAuditDialog.vue'
import { MagicStick } from '@element-plus/icons-vue'
import PullRefreshHint from '@promo/shared/components/PullRefreshHint.vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { useCommissionList } from './composables/useCommissionList'
import type { Order } from '@promo/shared/types'

const {
  loading,
  filterStatus,
  filterKeyword,
  filterReviewDateRange,
  filterCreatedDateRange,
  filterOnlyDuplicate,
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
} = useCommissionList()

// 是否存在生效中的筛选条件：决定结果提示用「筛选结果」还是「共 N 条」
const hasActiveFilter = computed(() =>
  Boolean(
    filterStatus.value ||
    filterKeyword.value ||
    filterReviewDateRange.value?.length ||
    filterCreatedDateRange.value?.length ||
    filterOnlyDuplicate.value
  )
)

const paymentDialogRef = ref<{ open: () => void } | null>(null)
const statDetailDialogRef = ref<{ open: (status: string, title: string) => void; refresh: () => Promise<void> } | null>(null)
// AI 一键审单弹窗：识别预览 → 人工确认 → 批量通过审核
const aiAuditDialogRef = ref<{ open: () => void } | null>(null)

// 合并前原始记录弹窗（只读，不做任何审核/删除/还原操作）
const mergedDialogVisible = ref(false)
const mergedOrder = ref<Order | null>(null)
const handleShowMerged = (row: Order) => {
  mergedOrder.value = row
  mergedDialogVisible.value = true
}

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

// 明细弹窗内的审核/驳回复用页面既有逻辑，完成后刷新弹窗当前页
const handleStatApprove = async (row: Order) => {
  if (await handleApprove(row)) await statDetailDialogRef.value?.refresh()
}

const handleStatReject = async (row: Order) => {
  if (await handleReject(row)) await statDetailDialogRef.value?.refresh()
}

// 打开「待发放 · 生成结算批次」弹窗；是否可入批由弹窗按结算候选实时判断
const openPaymentDialog = () => {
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

<style lang="scss" scoped>
/* AI 一键审单入口：桌面横向、移动端上下排列 */
.audit-entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  margin-bottom: 12px;
  border-radius: 8px;
  background: linear-gradient(90deg, rgba(64, 158, 255, 0.12), rgba(64, 158, 255, 0.02));
  border: 1px solid rgba(64, 158, 255, 0.24);

  &__text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  &__title {
    font-size: 14px;
    font-weight: 600;
    color: #303133;
  }

  &__desc {
    font-size: 12px;
    color: #606266;
    line-height: 1.4;
  }
}

@media (max-width: 768px) {
  .audit-entry {
    flex-direction: column;
    align-items: stretch;
    padding: 10px 12px;

    :deep(.el-button) {
      width: 100%;
    }
  }
}

/* 筛选结果提示：桌面与移动端同一位置、同一文案，数字取列表分页 total */
.filter-result-tip {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 12px;
  font-size: 13px;
  line-height: 1.4;
  color: #606266;

  strong {
    font-size: 14px;
    color: #303133;
  }

  &.is-empty {
    color: #e6a23c;

    strong {
      color: #e6a23c;
    }
  }
}

@media (max-width: 768px) {
  .filter-result-tip {
    margin-bottom: 8px;
    font-size: 12px;

    strong {
      font-size: 13px;
    }
  }
}
</style>
