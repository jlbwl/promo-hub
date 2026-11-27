<template>
  <!-- 移动端：可勾选卡片列表 -->
  <div
    v-if="isMobile"
    class="candidate-cards"
  >
    <div class="candidate-toolbar">
      <el-checkbox
        :model-value="allChecked"
        :indeterminate="someChecked"
        @change="toggleAll"
      >
        全选本页（{{ data.length }}）
      </el-checkbox>
      <span class="candidate-selected">已选 {{ selected.length }} 笔</span>
    </div>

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
      class="candidate-card"
      :class="{ 'is-checked': selected.includes(row.id) }"
      @click="toggleRow(row.id)"
    >
      <el-checkbox
        :model-value="selected.includes(row.id)"
        class="candidate-check"
        @click.stop
        @change="toggleRow(row.id)"
      />
      <div class="card-meta">
        <h4 class="card-title">
          {{ row.productName }}
          <el-tag
            v-if="row.optionLabel"
            size="small"
            type="info"
            effect="plain"
          >
            {{ row.optionLabel }}
          </el-tag>
          <el-tag
            size="small"
            :type="statusTag(row.status)"
            effect="plain"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
        </h4>
        <p class="card-sub">
          {{ row.userName || '-' }} · {{ maskPhoneText(row.userPhone) }}
        </p>
        <p class="card-time">
          审核：{{ formatDate(row.reviewedAt, 'YYYY-MM-DD HH:mm') || '-' }}
        </p>
      </div>
      <span class="card-price">{{ formatCentsWithSymbol(row.payableAmountCents || 0) }}</span>
    </article>

    <p
      v-if="!loading && !loadError && data.length === 0"
      class="card-empty"
    >
      暂无可结算订单（经理审核通过的订单会自动进入，驳回单按 0 元计入）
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

  <!-- 桌面端：多选表格 -->
  <template v-else>
    <el-table
      ref="tableRef"
      v-loading="loading"
      :data="data"
      row-key="id"
      empty-text="暂无可结算订单（经理审核通过的订单会自动进入，驳回单按 0 元计入）"
      border
      stripe
      style="width: 100%;"
      @selection-change="handleSelectionChange"
    >
      <el-table-column
        type="selection"
        width="48"
        reserve-selection
      />
      <el-table-column
        prop="productName"
        label="产品名称"
        min-width="180"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          <span>{{ row.productName }}</span>
          <el-tag
            v-if="row.optionLabel"
            size="small"
            type="info"
            style="margin-left: 6px;"
          >
            {{ row.optionLabel }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        prop="userName"
        label="客户"
        width="110"
        show-overflow-tooltip
      />
      <el-table-column
        label="手机号"
        width="130"
      >
        <template #default="{ row }">
          {{ maskPhoneText(row.userPhone) }}
        </template>
      </el-table-column>
      <el-table-column
        label="审核状态"
        width="100"
        align="center"
      >
        <template #default="{ row }">
          <el-tag
            size="small"
            :type="statusTag(row.status)"
          >
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column
        label="推广费"
        width="110"
        align="right"
      >
        <template #default="{ row }">
          <span class="amount">{{ formatCents(row.payableAmountCents || 0) }}</span>
        </template>
      </el-table-column>
      <el-table-column
        prop="reviewedAt"
        label="审核时间"
        width="170"
        align="center"
      />
      <el-table-column
        prop="createdAt"
        label="做单时间"
        width="170"
        align="center"
      />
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
import { computed, ref } from 'vue'
import { formatCents, formatCentsWithSymbol, formatDate } from '@promo/shared/utils/helpers'
import type { SettlementCandidate } from '@promo/shared/types'
import SkeletonList from '@promo/shared/components/SkeletonList.vue'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import { maskPhoneText } from '../utils'

const props = defineProps<{
  loading: boolean
  data: SettlementCandidate[]
  total: number
  page: number
  pageSize: number
  selected: string[]
  loadError?: string
}>()

const emit = defineEmits<{
  'update:selected': [value: string[]]
  'update:page': [value: number]
  'update:pageSize': [value: number]
  'page-change': []
}>()

const { isMobile } = useIsMobile()
const tableRef = ref<{ clearSelection: () => void } | null>(null)

const statusLabel = (status: string): string =>
  ({
    approved: '已通过',
    pending_payment: '待发放',
    settled: '已结算',
    rejected: '已驳回',
  })[status] || status

const statusTag = (status: string): 'primary' | 'success' | 'info' | 'warning' | 'danger' =>
  status === 'rejected'
    ? 'danger'
    : status === 'settled'
      ? 'success'
      : status === 'pending_payment'
        ? 'warning'
        : 'primary'

const firstLoading = computed(() => props.loading && props.data.length === 0)

const allChecked = computed(
  () => props.data.length > 0 && props.data.every((row) => props.selected.includes(row.id))
)
const someChecked = computed(
  () => !allChecked.value && props.data.some((row) => props.selected.includes(row.id))
)

const toggleRow = (id: string) => {
  const next = props.selected.includes(id)
    ? props.selected.filter((item) => item !== id)
    : [...props.selected, id]
  emit('update:selected', next)
}

const toggleAll = () => {
  if (allChecked.value) {
    const pageIds = new Set(props.data.map((row) => row.id))
    emit('update:selected', props.selected.filter((id) => !pageIds.has(id)))
    return
  }
  const merged = new Set([...props.selected, ...props.data.map((row) => row.id)])
  emit('update:selected', [...merged])
}

const handleSelectionChange = (rows: SettlementCandidate[]) => {
  emit('update:selected', rows.map((row) => row.id))
}

const handleMobilePageChange = (nextPage: number) => {
  emit('update:page', nextPage)
  emit('page-change')
  window.scrollTo({ top: 0 })
}

defineExpose({
  clearSelection: () => tableRef.value?.clearSelection(),
})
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

.candidate-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 2px 8px;
}

.candidate-selected {
  font-size: 12px;
  color: #409eff;
}

.candidate-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.candidate-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
  transition: border-color 0.15s;

  &.is-checked {
    border-color: #409eff;
    background: #f5f9ff;
  }
}

.candidate-check {
  margin-top: 2px;
}

.card-meta {
  flex: 1;
  min-width: 0;
}

.card-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
  word-break: break-all;
}

.card-sub,
.card-account,
.card-time {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
  word-break: break-all;
}

.card-price {
  flex: none;
  font-size: 15px;
  font-weight: 600;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.card-empty {
  padding: 40px 0;
  font-size: 14px;
  color: #909399;
  text-align: center;
}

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
