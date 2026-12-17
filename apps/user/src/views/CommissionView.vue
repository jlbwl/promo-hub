<template>
  <div
    class="commission-page"
    :class="{ 'has-active-filter': !!activeFilterText }"
  >
    <!-- 概览与检索区置于下拉刷新之外：筛选条需要吸顶（下拉刷新容器自带 overflow: hidden 会破坏 sticky） -->
    <OverviewCard
      :overview="overview"
      :exporting="exporting"
      :export-disabled="!loading && total === 0"
      @open-recycle="openRecycleBin"
      @export="exportFilteredOrders"
    />

    <!-- 检索区：关键字 + 结算状态胶囊；做单日期与交单状态收进「筛选」面板 -->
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

        <!-- 结算状态：沿用后端订单状态枚举，与产品大厅分类胶囊同一形态 -->
        <CategoryList
          :categories="statusCategories"
          :active-category="activeTab"
          @select="selectStatus"
        />

        <!-- 生效中的非状态条件：常驻展示当前检索口径，并提供一键清空 -->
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

    <!-- 做单日期 / 交单状态筛选面板 -->
    <CommissionFilterSheet
      v-model:show="showFilterSheet"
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
import CategoryList from '../components/CategoryList.vue'
import OverviewCard from './commission/components/OverviewCard.vue'
import RecordList from './commission/components/RecordList.vue'
import RecycleBinSheet from './commission/components/RecycleBinSheet.vue'
import MergedOrdersSheet from './commission/components/MergedOrdersSheet.vue'
import CommissionFilterSheet from './commission/components/CommissionFilterSheet.vue'
import { useCommission } from './commission/composables/useCommission'
import {
  COMMISSION_STATUS_OPTIONS,
  formatDateRange,
  submittedOptionLabel,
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
  onTabChange,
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
  setKeyword,
  applyKeyword,
  applyFilters,
  clearFilters,
  exporting,
  exportFilteredOrders,
} = useCommission()

// 列表容器引用：翻页后回到列表顶部，避免停留在上一页底部
const recordListRef = ref<{ $el: HTMLElement } | null>(null)

// 结算状态筛选项：与产品大厅分类胶囊共用同一组件与样式，仅数据源不同
const statusCategories = COMMISSION_STATUS_OPTIONS.map((option) => ({
  id: option.value,
  name: option.label,
  value: option.value,
}))

// 切换结算状态：保留其余检索条件，重置到第一页重新查询
const selectStatus = (status: string) => {
  if (status === activeTab.value) return
  activeTab.value = status
  onTabChange()
}

// 切换页码：拉取目标页后回到列表顶部
const handlePageChange = async (target: number) => {
  await changePage(target)
  recordListRef.value?.$el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

// 筛选面板：做单日期范围 + 交单状态一次性应用（只发一次请求）
const showFilterSheet = ref(false)
const handleApplyFilters = (payload: {
  startDate: string
  endDate: string
  submitted: SubmittedFilter
}) => {
  applyFilters({
    createdStartDate: payload.startDate,
    createdEndDate: payload.endDate,
    submitted: payload.submitted,
  })
}

// 吸顶区常驻展示的非状态条件摘要（结算状态由胶囊本身表达）
const activeFilterText = computed(() => {
  const parts: string[] = []
  const dateText = formatDateRange(createdStartDate.value, createdEndDate.value)
  if (dateText) parts.push(`做单日期 ${dateText}`)
  if (submittedFilter.value !== 'all') parts.push(submittedOptionLabel(submittedFilter.value))
  const trimmedKeyword = keyword.value.trim()
  if (trimmedKeyword) parts.push(`关键字「${trimmedKeyword}」`)
  return parts.join(' · ')
})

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

// 翻页回到列表顶部时避开吸顶检索区（条件摘要行展开时再让出 30px）
.commission-page :deep(.record-list) {
  scroll-margin-top: 92px;
}

.commission-page.has-active-filter :deep(.record-list) {
  scroll-margin-top: 122px;
}

// 检索条：延续原 Tab 的吸顶与分隔线，关键词行 + 胶囊行 + 条件摘要行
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

// 关键字搜索行：输入框自适应剩余宽度，筛选按钮始终可见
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
