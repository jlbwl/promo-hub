<template>
  <div
    class="commission-page"
    :class="{ 'has-active-filter': !!activeFilterText }"
  >
    <!-- 概览与检索区置于下拉刷新之外：筛选条需要吸顶（下拉刷新容器自带 overflow: hidden 会破坏 sticky） -->
    <OverviewCard
      :overview="overview"
      :active-status="statusFilter"
      @open-recycle="openRecycleBin"
      @select-status="handleSelectStatus"
    />

    <!-- 检索区：关键字搜索 + 导出 Excel + 筛选；结算状态/做单日期/交单状态都在筛选面板内 -->
    <div class="status-bar">
      <div class="status-inner">
        <div class="search-row">
          <van-search
            class="commission-search"
            :model-value="keyword"
            shape="round"
            clearable
            maxlength="50"
            placeholder="搜索姓名 / 手机号 / 产品 / 订单号"
            @update:model-value="setKeyword"
            @search="applyKeyword"
          />
          <ExportExcelButton
            :loading="exporting"
            :disabled="exportDisabled"
            @click="exportFilteredOrders"
          />
          <button
            type="button"
            class="filter-trigger"
            :class="{ 'is-active': filterCount > 0 }"
            aria-label="打开筛选面板"
            @click="showFilterSheet = true"
          >
            <van-icon name="filter-o" />
            <span>筛选</span>
            <span
              v-if="filterCount > 0"
              class="filter-trigger__badge"
            >{{ filterCount }}</span>
          </button>
        </div>

        <!-- 生效中的条件：常驻展示当前检索口径（含结算状态），并提供一键清空 -->
        <div
          v-if="activeFilterText"
          class="active-filter-row"
        >
          <span class="active-filter-text">{{ activeFilterText }}</span>
          <button
            type="button"
            class="active-filter-clear"
            @click="clearFilters"
          >
            清空
          </button>
        </div>
      </div>
    </div>

    <!-- 订单记录（下拉刷新：刷新概览与列表） -->
    <van-pull-refresh
      v-model="refreshing"
      @refresh="refreshData"
    >
      <!-- 订单记录列表（每页 10 条，底部翻页） -->
      <RecordList
        ref="recordListRef"
        :records="records"
        :loading="loading"
        :error="loadError"
        :page="page"
        :total="total"
        :page-size="pageSize"
        :filtered="hasActiveFilters"
        @page-change="handlePageChange"
        @retry="retryLoad"
        @show-merged="openMergedOrders"
        @clear-filters="clearFilters"
      />
    </van-pull-refresh>

    <!-- 结算状态 / 做单日期 / 交单状态筛选面板 -->
    <CommissionFilterSheet
      v-model:show="showFilterSheet"
      :status="statusFilter"
      :start-date="createdStartDate"
      :end-date="createdEndDate"
      :submitted="submittedFilter"
      @apply="handleApplyFilters"
      @clear="clearFilters"
    />

    <!-- 合并前原始记录（只读底账） -->
    <MergedOrdersSheet
      v-model:show="showMergedOrders"
      :order="mergedOrder"
    />

    <!-- 回收站弹窗 -->
    <RecycleBinSheet
      v-model:show="showRecycleBin"
      :orders="deletedOrders"
      :batch-purging="batchPurging"
      @restore="handleRestore"
      @purge="handlePurge"
      @batch-purge="handleBatchPurge"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import ExportExcelButton from '../components/ExportExcelButton.vue'
import OverviewCard from './commission/components/OverviewCard.vue'
import RecordList from './commission/components/RecordList.vue'
import RecycleBinSheet from './commission/components/RecycleBinSheet.vue'
import MergedOrdersSheet from './commission/components/MergedOrdersSheet.vue'
import CommissionFilterSheet from './commission/components/CommissionFilterSheet.vue'
import { useCommission } from './commission/composables/useCommission'
import {
  describeActiveConditions,
  type CommissionStatusFilter,
  type SubmittedFilter,
} from './commission/query'
import type { Order } from '@promo/shared/types'

const {
  activeTab,
  loading,
  loadError,
  refreshing,
  overview,
  records,
  page,
  pageSize,
  total,
  showRecycleBin,
  deletedOrders,
  batchPurging,
  changePage,
  retryLoad,
  refreshData,
  openRecycleBin,
  handleRestore,
  handlePurge,
  handleBatchPurge,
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
} = useCommission()

// 列表容器引用：翻页后回到列表顶部，避免停留在上一页底部
const recordListRef = ref<{ $el: HTMLElement } | null>(null)

// 结算状态即当前激活状态值（由筛选面板写入），传给面板用于回显
const statusFilter = computed(() => activeTab.value as CommissionStatusFilter)

// 切换页码：拉取目标页后回到列表顶部
const handlePageChange = async (target: number) => {
  await changePage(target)
  recordListRef.value?.$el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

// 筛选面板：结算状态 + 做单日期范围 + 交单状态一次性应用（只发一次请求）
const showFilterSheet = ref(false)
const handleApplyFilters = (payload: {
  status: CommissionStatusFilter
  startDate: string
  endDate: string
  submitted: SubmittedFilter
}) => {
  applyFilters({
    status: payload.status,
    createdStartDate: payload.startDate,
    createdEndDate: payload.endDate,
    submitted: payload.submitted,
  })
}

// 概览卡统计项：点击即切换结算状态（再次点击已选项由卡片侧转为「全部」）
const handleSelectStatus = (status: CommissionStatusFilter) => {
  applyFilters({ status })
}

// 吸顶区条件摘要：结算状态、做单日期、交单状态、关键字按当前生效条件展示
const activeFilterText = computed(() => describeActiveConditions(currentFilters()))

// 导出按钮：当前检索无结果时禁用（导出内部仍会兜底提示）
const exportDisabled = computed(() => !loading.value && total.value === 0)

// 合并前原始记录弹层（只读，不做任何审核/删除/还原操作）
const showMergedOrders = ref(false)
const mergedOrder = ref<Order | null>(null)
const openMergedOrders = (record: Order) => {
  mergedOrder.value = record
  showMergedOrders.value = true
}
</script>

<style scoped lang="scss">
.commission-page {
  min-height: 100%;
  background-color: var(--paper);
}

// 翻页回到列表顶部时避开吸顶检索区（现在只有搜索行；摘要行展开时再让出 30px）
.commission-page :deep(.record-list) {
  scroll-margin-top: 56px;
}

.commission-page.has-active-filter :deep(.record-list) {
  scroll-margin-top: 86px;
}

// 检索条：吸顶的搜索行 + 条件摘要行（结算状态等条件已收进筛选面板）
.status-bar {
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 0 14px 8px;
  background: var(--paper);
  border-bottom: 1px solid var(--line-soft);
}

.status-inner {
  padding: 0;
}

// 关键字搜索行：输入框自适应剩余宽度，导出与筛选按钮始终可见
.search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
}

.commission-search {
  flex: 1;
  min-width: 0;

  :deep(.van-search) {
    padding: 0;
    background: transparent;
  }

  :deep(.van-search__content) {
    background: var(--mast-chip-bg);
  }
}

.filter-trigger {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;

  &.is-active {
    border-color: var(--brand);
    color: var(--brand);
    font-weight: 650;
  }
}

.filter-trigger__badge {
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--brand);
  color: #fff;
  font-size: 9px;
  line-height: 14px;
  text-align: center;
}

.active-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.active-filter-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 11px;
  color: var(--muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.active-filter-clear {
  flex: 0 0 auto;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--brand);
  font-size: 11.5px;
  cursor: pointer;
}

// 桌面 / 宽屏：主视觉、概览卡、检索区与记录列表统一限宽居中
@include desktop {
  .status-bar {
    padding: 0 24px 8px;
  }

  .status-inner {
    max-width: 1180px;
    margin: 0 auto;
  }

  .commission-page :deep(.record-list) {
    max-width: 1180px;
    margin: 0 auto;
    padding: 12px 24px 0;
  }
}
</style>
