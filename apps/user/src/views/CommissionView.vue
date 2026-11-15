<template>
  <div class="commission-page">
    <!-- 顶部 hero（与产品大厅一致：大标题在这里，不再用导航栏重复） -->
    <div class="commission-mast">
      <div class="mast-inner">
        <div class="mast-row">
          <span class="mast-brand">COMMISSION</span>
          <span
            class="recycle-link"
            @click="openRecycleBin"
          >
            回收站
          </span>
        </div>
        <div class="title-row">
          <h1>我的佣金</h1>
        </div>
      </div>
    </div>

    <!-- 概览与状态筛选置于下拉刷新之外：筛选条需要吸顶（下拉刷新容器自带 overflow: hidden 会破坏 sticky） -->
    <OverviewCard :overview="overview" />

    <!-- 状态筛选：与产品大厅分类胶囊保持同一形态 -->
    <div class="status-bar">
      <div class="status-inner">
        <CategoryList
          :categories="statusCategories"
          :active-category="activeTab"
          @select="selectStatus"
        />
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
        @page-change="handlePageChange"
        @retry="retryLoad"
        @deleted="handleDeleted"
        @fund-submitted="handleFundSubmitted"
        @show-merged="openMergedOrders"
      />
    </van-pull-refresh>

    <!-- 合并前原始记录（只读底账） -->
    <MergedOrdersSheet
      v-model:show="showMergedOrders"
      :order="mergedOrder"
    />

    <!-- 回收站弹窗 -->
    <RecycleBinSheet
      v-model:show="showRecycleBin"
      :orders="deletedOrders"
      @restore="handleRestore"
      @purge="handlePurge"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import CategoryList from '../components/CategoryList.vue'
import OverviewCard from './commission/components/OverviewCard.vue'
import RecordList from './commission/components/RecordList.vue'
import RecycleBinSheet from './commission/components/RecycleBinSheet.vue'
import MergedOrdersSheet from './commission/components/MergedOrdersSheet.vue'
import { useCommission } from './commission/composables/useCommission'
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
  changePage,
  retryLoad,
  refreshData,
  onTabChange,
  openRecycleBin,
  handleRestore,
  handlePurge,
} = useCommission()

// 列表容器引用：翻页后回到列表顶部，避免停留在上一页底部
const recordListRef = ref<{ $el: HTMLElement } | null>(null)

// 状态筛选项：与产品大厅分类胶囊共用同一组件与样式，仅数据源不同
const statusCategories = [
  { id: 'all', name: '全部', value: 'all' },
  { id: 'pending', name: '待审核', value: 'pending' },
  { id: 'approved', name: '已通过', value: 'approved' },
  { id: 'pending_payment', name: '待发放', value: 'pending_payment' },
  { id: 'settled', name: '已发放', value: 'settled' },
  { id: 'rejected', name: '已驳回', value: 'rejected' },
]

// 切换状态：与原先 van-tabs 的 change 行为一致（重置到第一页重新查询）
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

// 合并前原始记录弹层（只读，不做任何审核/删除/还原操作）
const showMergedOrders = ref(false)
const mergedOrder = ref<Order | null>(null)
const openMergedOrders = (record: Order) => {
  mergedOrder.value = record
  showMergedOrders.value = true
}

// 删除成功后：从列表中移除记录并更新统计
const handleDeleted = (record: Order) => {
  const index = records.value.findIndex(r => r.id === record.id)
  if (index > -1) {
    records.value.splice(index, 1)
  }
  // 分页总数同步减少；本页被删空时回退上一页
  if (total.value > 0) total.value--
  if (records.value.length === 0 && page.value > 1) {
    changePage(page.value - 1)
  }
  // 更新统计
  overview.total--
  const statusKey = record.status === 'pending_payment' ? 'pendingPayment' : record.status
  if (overview[statusKey as keyof typeof overview]) {
    (overview[statusKey as keyof typeof overview] as number)--
  }
}

// 提交资金号成功后：更新订单记录中的资金号
const handleFundSubmitted = (record: Order, fundAccount: string) => {
  record.fundAccount = fundAccount
}
</script>

<style scoped lang="scss">
.commission-page {
  min-height: 100%;
  background-color: var(--paper);
}

.commission-mast {
  position: relative;
  overflow: hidden;
  padding: 10px 14px 14px;
  background: var(--mast);
  border-bottom: 1px solid var(--mast-bottom);
  color: var(--mast-ink);

  &::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      96deg,
      var(--stripe) 0 1px,
      transparent 1px 7px
    );
  }
}

.mast-inner {
  position: relative;
  z-index: 1;
}

.mast-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;

  .mast-brand {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.22em;
    color: var(--mast-accent);
  }

  .recycle-link {
    font-size: 12px;
    color: var(--mast-accent);
  }
}

.title-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  margin-top: 8px;

  h1 {
    margin: 0;
    font-size: var(--fs-display);
    font-weight: 650;
    letter-spacing: 0.01em;
    color: var(--mast-ink);
  }
}

// 翻页回到列表顶部时避开吸顶的筛选条
.commission-page :deep(.record-list) {
  scroll-margin-top: 48px;
}

// 状态筛选条：延续原 Tab 的吸顶与分隔线，胶囊本身沿用 CategoryList 的形态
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

// 桌面 / 宽屏：主视觉、概览卡、Tab 与记录列表统一限宽居中
@include desktop {
  .commission-mast {
    padding: 14px 24px 16px;
  }

  .mast-inner {
    max-width: 1180px;
    margin: 0 auto;
  }

  .commission-page :deep(.commission-overview) {
    max-width: 1180px;
    margin: 0 auto;
    padding: 16px 24px 4px;
  }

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
