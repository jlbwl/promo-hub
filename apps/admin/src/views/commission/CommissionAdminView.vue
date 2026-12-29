<template>
  <div
    ref="pageRef"
    class="commission-admin"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>
    <!-- 统计卡片 -->
    <StatCards
      :stats="stats"
      @select="openStatDetail"
    />

    <!-- 筛选栏 -->
    <FilterBar
      v-model:keyword="filterKeyword"
      v-model:status="filterStatus"
      v-model:manager="filterManager"
      v-model:team="filterTeam"
      v-model:review-date="filterReviewDate"
      :managers="managers"
      :team-options="teamOptions"
      :exporting="exporting"
      @change="fetchData"
      @reset="handleReset"
      @export="exportAll"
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

    <!-- 加载失败：无数据时整块失败态，有旧数据时顶部提示可重试 -->
    <LoadFailed
      v-if="loadError && tableData.length === 0"
      message="佣金订单加载失败"
      :retrying="loading"
      @retry="fetchData"
    />
    <template v-else>
      <LoadFailed
        v-if="loadError"
        compact
        message="刷新失败，当前显示的是上次数据"
        :retrying="loading"
        @retry="fetchData"
      />

      <!-- 数据表格与分页（移动端切换为卡片形态） -->
      <OrderTable
        v-if="!isMobile"
        v-model:page="pagination.page"
        v-model:page-size="pagination.pageSize"
        :loading="loading"
        :data="tableData"
        :managers="managers"
        :total="pagination.total"
        @page-change="fetchData"
        @delete="openDelete"
        @show-merged="openMergedOrders"
      />

      <OrderCardList
        v-else
        v-model:page="pagination.page"
        v-model:page-size="pagination.pageSize"
        :loading="loading"
        :data="tableData"
        :managers="managers"
        :total="pagination.total"
        @page-change="fetchData"
        @delete="openDelete"
        @show-merged="openMergedOrders"
      />
    </template>

    <!-- 合并前原始记录（只读底账） -->
    <MergedOrdersDialog
      v-model="mergedDialogVisible"
      :order="mergedOrder"
    />

    <!-- 弹窗组 -->
    <DeleteOrderDialog
      ref="deleteDialogRef"
      @success="refreshAll"
    />
    <StatDetailDialog
      ref="statDetailDialogRef"
      :managers="managers"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import StatCards from './components/StatCards.vue'
import FilterBar from './components/FilterBar.vue'
import OrderTable from './components/OrderTable.vue'
import OrderCardList from './components/OrderCardList.vue'
import DeleteOrderDialog from './components/DeleteOrderDialog.vue'
import StatDetailDialog from './components/StatDetailDialog.vue'
import MergedOrdersDialog from './components/MergedOrdersDialog.vue'
import { useCommissionAdmin } from './composables/useCommissionAdmin'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import type { Order } from '@promo/shared/types'

// 移动端切换为卡片形态，桌面端保持表格
const { isMobile } = useIsMobile()

const {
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
  fetchData,
  handleReset,
  refreshAll,
  exporting,
  exportAll,
} = useCommissionAdmin()

// 是否存在生效中的筛选条件：决定结果提示用「筛选结果」还是「共 N 条」
const hasActiveFilter = computed(() =>
  Boolean(
    filterStatus.value ||
    filterManager.value ||
    filterTeam.value ||
    filterKeyword.value ||
    filterReviewDate.value?.length
  )
)

// 移动端下拉刷新：复用 fetchData（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(() => fetchData(), pageRef)

const deleteDialogRef = ref<{ open: (row: Order) => void } | null>(null)
const statDetailDialogRef = ref<{ open: (status: string, title: string) => void } | null>(null)

// 打开统计明细弹窗
const openStatDetail = (status: string, title: string) => statDetailDialogRef.value?.open(status, title)
// 打开删除确认弹窗
const openDelete = (row: Order) => deleteDialogRef.value?.open(row)

// 合并前原始记录弹窗（只读，不做任何审核/删除/还原操作）
const mergedDialogVisible = ref(false)
const mergedOrder = ref<Order | null>(null)
const openMergedOrders = (row: Order) => {
  mergedOrder.value = row
  mergedDialogVisible.value = true
}
</script>

<style lang="scss" scoped>
/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
}

.commission-admin {
  // 表格最小宽度：作用于订单表格与统计明细弹窗表格
  :deep(.el-table) {
    min-width: 900px;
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

  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .commission-admin {
    :deep(.el-table) {
      font-size: 11px;
    }

    :deep(.el-table th) {
      font-size: 11px;
      padding: 6px 4px;
    }

    :deep(.el-table td) {
      padding: 6px 4px;
    }

    :deep(.el-dialog) {
      width: 95% !important;
    }
  }
}
</style>
