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

    <!-- 页面内容（下拉刷新：概览 + 订单列表） -->
    <van-pull-refresh
      v-model="refreshing"
      @refresh="refreshData"
    >
      <OverviewCard :overview="overview" />

      <!-- Tab 切换 -->
      <van-tabs
        v-model:active="activeTab"
        sticky
        @change="onTabChange"
      >
        <van-tab
          title="全部"
          name="all"
        />
        <van-tab
          title="待审核"
          name="pending"
        />
        <van-tab
          title="已通过"
          name="approved"
        />
        <van-tab
          title="待发放"
          name="pending_payment"
        />
        <van-tab
          title="已发放"
          name="settled"
        />
        <van-tab
          title="已驳回"
          name="rejected"
        />
      </van-tabs>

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

.commission-page :deep(.van-tabs__wrap) {
  border-bottom: 1px solid var(--line-soft);
}

.commission-page :deep(.van-tabs__nav) {
  padding: 0 6px;
}

.commission-page :deep(.van-tab) {
  font-size: 12px;
  font-weight: 500;
}

.commission-page :deep(.van-tab--active) {
  font-weight: 650;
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

  .commission-page :deep(.van-tabs__wrap) {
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
