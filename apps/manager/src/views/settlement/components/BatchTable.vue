<template>
  <!-- 移动端：卡片列表 + 分页 -->
  <div
    v-if="isMobile"
    class="batch-cards"
  >
    <SkeletonList
      v-if="firstLoading"
      variant="text"
    />
    <p
      v-if="loadError && !data.length && !loading"
      class="card-empty"
    >
      {{ loadError }}
    </p>
    <article
      v-for="row in data"
      :key="row.id"
      class="batch-card"
      @click="emit('view', row)"
    >
      <div class="card-main">
        <div class="card-left">
          <h4 class="card-title">
            {{ row.batchNo }}
          </h4>
          <p class="card-sub">
            {{ row.managerNameSnapshot || '-' }} · {{ row.itemCount }} 笔
          </p>
          <p class="card-time">
            创建：{{ formatDate(row.createdAt, 'YYYY-MM-DD HH:mm') || '-' }}
          </p>
        </div>
        <div class="card-right">
          <span class="card-price">{{ formatCentsWithSymbol(row.totalPayableCents) }}</span>
          <el-tag
            size="small"
            round
            :type="batchStatusTag(row.status)"
          >
            {{ batchStatusText(row.status) }}
          </el-tag>
        </div>
      </div>
      <p class="card-progress">
        已打款 {{ row.paidItemCount }} / 已到账 {{ row.confirmedItemCount }} / 共 {{ row.itemCount }}
      </p>
    </article>
    <p
      v-if="!loading && !loadError && data.length === 0"
      class="card-empty"
    >
      暂无结算批次
    </p>
    <div
      v-if="total > 0"
      class="pagination-container pagination-container--mobile"
    >
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :pager-count="5"
        size="small"
        background
        layout="total, prev, pager, next"
        @current-change="handleMobilePageChange"
      />
    </div>
  </div>

  <!-- 桌面端：表格 -->
  <template v-else>
    <el-table
      v-loading="loading"
      :data="data"
      empty-text="暂无结算批次"
      border
      stripe
      style="width: 100%;"
      @row-click="emit('view', $event)"
    >
      <el-table-column
        prop="batchNo"
        label="批次号"
        min-width="180"
        show-overflow-tooltip
      />
      <el-table-column
        prop="managerNameSnapshot"
        label="经理/团队"
        min-width="140"
        show-overflow-tooltip
      />
      <el-table-column
        label="状态"
        width="110"
        align="center"
      >
        <template #default="{ row }">
          <el-tag :type="batchStatusTag(row.status)">
            {{ batchStatusText(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="应付总额"
        width="130"
        align="right"
      >
        <template #default="{ row }">
          <span class="amount">{{ formatCents(row.totalPayableCents) }}</span>
        </template>
      </el-table-column>
      <el-table-column
        label="打款进度"
        width="140"
        align="center"
      >
        <template #default="{ row }">
          {{ row.paidItemCount }} / {{ row.confirmedItemCount }} / {{ row.itemCount }}
        </template>
      </el-table-column>
      <el-table-column
        prop="fundingAccount"
        label="付款账户"
        min-width="150"
        show-overflow-tooltip
      />
      <el-table-column
        prop="createdAt"
        label="创建时间"
        width="170"
        align="center"
      />
      <el-table-column
        label="操作"
        width="90"
        align="center"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            text
            type="primary"
            size="small"
            @click.stop="emit('view', row)"
          >
            详情
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="pagination-container">
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[10, 20, 50]"
        :total="total"
        layout="total, sizes, prev, pager, next"
        background
        @update:current-page="emit('update:page', $event)"
        @update:page-size="emit('update:pageSize', $event)"
        @size-change="emit('page-change')"
        @current-change="emit('page-change')"
      />
    </div>
  </template>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { formatCents, formatCentsWithSymbol, formatDate } from '@promo/shared/utils/helpers'
import type { SettlementBatch } from '@promo/shared/types'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { batchStatusTag, batchStatusText } from '../utils'

const props = defineProps<{
  loading: boolean
  data: SettlementBatch[]
  total: number
  page: number
  pageSize: number
  loadError?: string
}>()

const emit = defineEmits<{
  'update:page': [value: number]
  'update:pageSize': [value: number]
  'page-change': []
  view: [row: SettlementBatch]
}>()

const { isMobile } = useIsMobile()
const firstLoading = computed(() => props.loading && props.data.length === 0)

const handleMobilePageChange = (nextPage: number) => {
  emit('update:page', nextPage)
  emit('page-change')
  window.scrollTo({ top: 0 })
}
</script>

<style lang="scss" scoped>
.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.amount {
  font-variant-numeric: tabular-nums;
}

.batch-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.batch-card {
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
}

.card-main {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.card-left {
  flex: 1;
  min-width: 0;
}

.card-title {
  margin: 0 0 6px;
  overflow: hidden;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-sub,
.card-time {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
}

.card-right {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  max-width: 45%;
}

.card-price {
  font-size: 16px;
  font-weight: 600;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.card-progress {
  margin: 8px 0 0;
  font-size: 12px;
  color: #a8abb2;
}

.card-empty {
  padding: 40px 0;
  font-size: 14px;
  color: #909399;
  text-align: center;
}

/* 移动端分页：居中单行，320px 不溢出（与佣金列表一致） */
.pagination-container--mobile {
  justify-content: center;
  margin-top: 12px;
  padding-bottom: 4px;
  overflow: hidden;

  :deep(.el-pagination) {
    flex-wrap: nowrap;
    white-space: nowrap;
    column-gap: 2px;
  }

  :deep(.el-pagination__total) {
    margin-right: 2px;
    font-size: 12px;
  }

  :deep(.btn-prev),
  :deep(.btn-next) {
    margin-left: 0;
    margin-right: 0;
  }

  :deep(.el-pager li) {
    margin: 0 2px;
  }
}
</style>
