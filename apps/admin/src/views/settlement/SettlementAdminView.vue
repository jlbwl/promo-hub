<template>
  <div class="settlement-admin">
    <div class="page-head">
      <div>
        <h3>线下结算</h3>
        <p>批次复核、到账确认、部分打款与对账导出；金额统一精确到分。</p>
      </div>
      <div class="page-actions">
        <el-button @click="openReconciliation">
          对账汇总
        </el-button>
        <el-button
          :loading="exporting"
          @click="handleExportItems"
        >
          导出明细
        </el-button>
        <el-button
          type="primary"
          plain
          @click="fetchBatchesData"
        >
          刷新
        </el-button>
      </div>
    </div>

    <!-- 桌面端：内联筛选，保持原样 -->
    <div
      v-if="!isMobile"
      class="filter-bar"
    >
      <el-select
        v-model="filterManager"
        placeholder="全部经理"
        clearable
        filterable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          v-for="manager in managers"
          :key="manager.id"
          :label="manager.teamName || manager.name || manager.id"
          :value="manager.id"
        />
      </el-select>
      <el-select
        v-model="filterStatus"
        placeholder="全部状态"
        clearable
        class="filter-item"
        @change="handleFilterChange"
      >
        <el-option
          v-for="option in SETTLEMENT_BATCH_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-input
        v-model="filterKeyword"
        placeholder="批次号 / 经理"
        clearable
        class="filter-search"
        @keyup.enter="handleFilterChange"
        @clear="handleFilterChange"
      />
      <el-date-picker
        v-model="filterDateRange"
        type="daterange"
        value-format="YYYY-MM-DD"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        class="filter-date"
        @change="handleFilterChange"
      />
      <el-button
        type="primary"
        @click="handleFilterChange"
      >
        查询
      </el-button>
      <el-button @click="handleReset">
        重置
      </el-button>
    </div>

    <!-- 移动端：筛选收进抽屉 -->
    <div
      v-else
      class="mobile-filter-bar settlement-filter-bar"
    >
      <el-button
        icon="Filter"
        class="mobile-filter-btn"
        @click="openFilterDrawer"
      >
        筛选
      </el-button>
    </div>

    <MobileFilterDrawer
      v-if="isMobile"
      ref="filterDrawer"
      @confirm="handleDrawerConfirm"
      @reset="handleDrawerReset"
    >
      <el-select
        v-model="filterManager"
        placeholder="全部经理"
        clearable
        filterable
      >
        <el-option
          v-for="manager in managers"
          :key="manager.id"
          :label="manager.teamName || manager.name || manager.id"
          :value="manager.id"
        />
      </el-select>
      <el-select
        v-model="filterStatus"
        placeholder="全部状态"
        clearable
      >
        <el-option
          v-for="option in SETTLEMENT_BATCH_STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-input
        v-model="filterKeyword"
        placeholder="批次号 / 经理"
        clearable
      />
      <el-date-picker
        v-model="drawerStartDate"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="开始日期"
        :editable="false"
        :disabled-date="disableStartDate"
        popper-class="admin-date-popper"
        clearable
      />
      <el-date-picker
        v-model="drawerEndDate"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="结束日期"
        :editable="false"
        :disabled-date="disableEndDate"
        popper-class="admin-date-popper"
        clearable
      />
    </MobileFilterDrawer>

    <LoadFailed
      v-if="loadError && list.length === 0"
      message="结算批次加载失败"
      :retrying="loading"
      @retry="fetchBatchesData"
    />
    <template v-else>
      <LoadFailed
        v-if="loadError"
        compact
        message="刷新失败，当前显示的是上次数据"
        :retrying="loading"
        @retry="fetchBatchesData"
      />

      <el-table
        v-if="!isMobile"
        v-loading="loading"
        :data="list"
        border
        stripe
        empty-text="暂无结算批次"
        style="width: 100%;"
      >
      <el-table-column
        prop="batchNo"
        label="批次号"
        min-width="190"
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
        label="到账金额"
        width="130"
        align="right"
      >
        <template #default="{ row }">
          <span class="amount">
            {{ row.fundingAmountCents === null ? '—' : formatCents(row.fundingAmountCents) }}
          </span>
        </template>
      </el-table-column>
      <el-table-column
        label="打款 / 确认 / 总数"
        width="150"
        align="center"
      >
        <template #default="{ row }">
          {{ row.paidItemCount }} / {{ row.confirmedItemCount }} / {{ row.itemCount }}
        </template>
      </el-table-column>
      <el-table-column
        prop="createdAt"
        label="创建时间"
        width="170"
        align="center"
      />
      <el-table-column
        label="操作"
        width="100"
        align="center"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button
            text
            type="primary"
            size="small"
            @click="openDetail(row)"
          >
            详情
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <!-- 移动端：批次卡片，字段与桌面表格一致 -->
    <div
      v-else
      v-loading="loading"
      class="batch-card-list"
    >
      <el-empty
        v-if="!loading && list.length === 0"
        description="暂无结算批次"
      />
      <article
        v-for="batch in list"
        :key="batch.id"
        class="batch-card"
      >
        <header class="batch-card-head">
          <span class="batch-no">{{ batch.batchNo }}</span>
          <el-tag :type="batchStatusTag(batch.status)">
            {{ batchStatusText(batch.status) }}
          </el-tag>
        </header>
        <p class="batch-manager">
          {{ batch.managerNameSnapshot || '—' }}
        </p>
        <div class="batch-stats">
          <div class="batch-stat">
            <span>应付总额</span>
            <strong class="amount">{{ formatCents(batch.totalPayableCents) }}</strong>
          </div>
          <div class="batch-stat">
            <span>到账金额</span>
            <strong class="amount">
              {{ batch.fundingAmountCents === null ? '—' : formatCents(batch.fundingAmountCents) }}
            </strong>
          </div>
          <div class="batch-stat">
            <span>打款/确认/总数</span>
            <strong>{{ batch.paidItemCount }} / {{ batch.confirmedItemCount }} / {{ batch.itemCount }}</strong>
          </div>
        </div>
        <div class="batch-card-foot">
          <span class="batch-time">
            创建 {{ batch.createdAt }}
            <template v-if="batch.completedAt">
              · 完成 {{ batch.completedAt }}
            </template>
          </span>
          <button
            type="button"
            class="batch-detail-btn"
            @click="openDetail(batch)"
          >
            详情
          </button>
        </div>
      </article>
    </div>

    <div class="pagination-container">
      <span
        v-if="isMobile"
        class="pagination-total"
      >共 {{ pagination.total }} 条</span>
      <el-pagination
        v-model:current-page="pagination.page"
        v-model:page-size="pagination.pageSize"
        :page-sizes="[10, 20, 50]"
        :total="pagination.total"
        :layout="paginationLayout"
        :pager-count="isMobile ? 5 : 7"
        :size="isMobile ? 'small' : 'default'"
        background
        @size-change="handleFilterChange"
        @current-change="fetchBatchesData"
      />
    </div>
    </template>

    <!-- 对账汇总：经理维度 + 平台维度 -->
    <el-dialog
      v-model="reconciliationVisible"
      title="对账汇总"
      width="860px"
      class="mobile-fullscreen-dialog"
      append-to-body
    >
      <div class="recon-filter">
        <el-date-picker
          v-model="reconDateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
        />
        <el-select
          v-model="reconManager"
          placeholder="全部经理"
          clearable
          filterable
          class="recon-manager"
        >
          <el-option
            v-for="manager in managers"
            :key="manager.id"
            :label="manager.teamName || manager.name || manager.id"
            :value="manager.id"
          />
        </el-select>
        <el-button
          type="primary"
          :loading="reconLoading"
          @click="loadReconciliation"
        >
          统计
        </el-button>
      </div>

      <div
        v-loading="reconLoading"
        class="recon-body"
      >
        <div class="recon-summary">
          <div class="recon-item">
            <span>批次数</span>
            <strong>{{ summary.batchCount }}</strong>
          </div>
          <div class="recon-item">
            <span>明细数</span>
            <strong>{{ summary.itemCount }}</strong>
          </div>
          <div class="recon-item">
            <span>应付总额</span>
            <strong>{{ formatCentsWithSymbol(summary.totalPayableCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已确认到账（经理）</span>
            <strong>{{ formatCentsWithSymbol(summary.fundingConfirmedCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已打款（推广者）</span>
            <strong>{{ formatCentsWithSymbol(summary.paidCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>已确认到账（推广者）</span>
            <strong>{{ formatCentsWithSymbol(summary.confirmedCents) }}</strong>
          </div>
          <div class="recon-item">
            <span>打款失败 / 取消明细</span>
            <strong>{{ summary.failedCount }} / {{ summary.canceledCount }}</strong>
          </div>
        </div>

        <el-table
          :data="byManager"
          border
          size="small"
          empty-text="所选范围内暂无数据"
        >
          <el-table-column
            prop="managerNameSnapshot"
            label="经理/团队"
            min-width="140"
            show-overflow-tooltip
          />
          <el-table-column
            label="批次数"
            width="80"
            align="center"
          >
            <template #default="{ row }">
              {{ row.batchCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="明细数"
            width="80"
            align="center"
          >
            <template #default="{ row }">
              {{ row.itemCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="应付总额"
            min-width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.totalPayableCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="经理已付到账"
            min-width="130"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.fundingConfirmedCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="平台已打款"
            min-width="120"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.paidCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="推广者已到账"
            min-width="130"
            align="right"
          >
            <template #default="{ row }">
              {{ formatCents(row.confirmedCents) }}
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <el-button @click="reconciliationVisible = false">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="byManager.length === 0"
          @click="handleExportReconciliation"
        >
          导出对账汇总
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { get } from '@promo/shared/utils/request'
import { formatCents, formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import { SETTLEMENT_BATCH_STATUS_OPTIONS } from '@promo/shared/utils/constants'
import type {
  Manager,
  SettlementBatch,
  SettlementReconciliation,
} from '@promo/shared/types'
import { exportItemsCsv, fetchBatches, fetchReconciliation, saveBlob } from './api'
import {
  batchStatusTag,
  batchStatusText,
  dateRangeQuery,
  formatDateValue,
  isDateRangeReversed,
  showSettlementError,
  toDateRange,
} from './utils'
import { useIsMobile } from '../../composables/useIsMobile'
import MobileFilterDrawer from '../../components/MobileFilterDrawer.vue'

const router = useRouter()
const { isMobile } = useIsMobile()
const filterDrawer = ref<InstanceType<typeof MobileFilterDrawer> | null>(null)
// 移动端隐藏每页条数，避免分页器超出视口
const paginationLayout = computed(() =>
  isMobile.value ? 'prev, pager, next' : 'total, sizes, prev, pager, next',
)

const loading = ref(false)
// 批次列表是否加载失败：失败时展示失败态与重试入口
const loadError = ref(false)
const exporting = ref(false)
const list = ref<SettlementBatch[]>([])
const pagination = reactive({ page: 1, pageSize: 20, total: 0 })
const managers = ref<Manager[]>([])

const filterManager = ref('')
const filterStatus = ref('')
const filterKeyword = ref('')
const filterDateRange = ref<string[] | null>(null)

const reconciliationVisible = ref(false)
const reconLoading = ref(false)
const reconDateRange = ref<string[] | null>(null)
const reconManager = ref('')
const summary = reactive({
  batchCount: 0,
  itemCount: 0,
  totalPayableCents: 0,
  fundingConfirmedCents: 0,
  paidCents: 0,
  confirmedCents: 0,
  failedCount: 0,
  canceledCount: 0,
})
const byManager = ref<SettlementReconciliation['byManager']>([])

const fetchManagers = async () => {
  try {
    const res = await get<Manager[]>('/managers')
    managers.value = res.data || []
  } catch {
    managers.value = []
  }
}

const fetchBatchesData = async () => {
  loading.value = true
  loadError.value = false
  try {
    const result = await fetchBatches({
      managerId: filterManager.value || undefined,
      status: filterStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      ...dateRangeQuery(filterDateRange.value),
      page: pagination.page,
      pageSize: pagination.pageSize,
    })
    list.value = result.list || []
    pagination.total = result.total || 0
  } catch (error) {
    loadError.value = true
    showSettlementError(error, '获取结算批次失败')
  } finally {
    loading.value = false
  }
}

const handleFilterChange = () => {
  pagination.page = 1
  fetchBatchesData()
}

const handleReset = () => {
  filterManager.value = ''
  filterStatus.value = ''
  filterKeyword.value = ''
  filterDateRange.value = null
  handleFilterChange()
}

// 移动端筛选抽屉：日期拆成起止两个单日选择，避免范围面板在窄屏被裁切
const drawerStartDate = ref('')
const drawerEndDate = ref('')

const openFilterDrawer = () => {
  drawerStartDate.value = filterDateRange.value?.[0] || ''
  drawerEndDate.value = filterDateRange.value?.[1] || ''
  filterDrawer.value?.open()
}

const handleDrawerConfirm = () => {
  if (isDateRangeReversed(drawerStartDate.value, drawerEndDate.value)) {
    ElMessage.warning('开始日期不能晚于结束日期')
    return
  }
  // 只选一端时保留其位置：开始日期仍是下界、结束日期仍是上界，
  // 不能压缩数组，否则只选结束日期会被当成开始日期造成区间反转
  filterDateRange.value = toDateRange(drawerStartDate.value, drawerEndDate.value)
  handleFilterChange()
}

// 移动端两个单日选择器互相限制，避免选出倒置区间
const disableStartDate = (date: Date) =>
  Boolean(drawerEndDate.value) && formatDateValue(date) > drawerEndDate.value
const disableEndDate = (date: Date) =>
  Boolean(drawerStartDate.value) && formatDateValue(date) < drawerStartDate.value

// 移动端筛选抽屉重置：清空条件后刷新并收起抽屉
const handleDrawerReset = () => {
  drawerStartDate.value = ''
  drawerEndDate.value = ''
  handleReset()
  filterDrawer.value?.close()
}

const openDetail = (row: SettlementBatch) => {
  router.push(`/settlements/${row.id}`)
}

const handleExportItems = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await exportItemsCsv({
      managerId: filterManager.value || undefined,
      status: filterStatus.value || undefined,
      keyword: filterKeyword.value.trim() || undefined,
      ...dateRangeQuery(filterDateRange.value),
    })
    saveBlob(blob, `结算明细_${new Date().toISOString().slice(0, 10)}.csv`)
  } catch (error) {
    showSettlementError(error, '导出明细失败')
  } finally {
    exporting.value = false
  }
}

const openReconciliation = () => {
  reconciliationVisible.value = true
  if (!reconDateRange.value) {
    const now = new Date()
    const first = new Date(now.getFullYear(), now.getMonth(), 1)
    const fmt = (date: Date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    reconDateRange.value = [fmt(first), fmt(now)]
  }
  loadReconciliation()
}

const loadReconciliation = async () => {
  reconLoading.value = true
  try {
    const result = await fetchReconciliation({
      managerId: reconManager.value || undefined,
      startDate: reconDateRange.value?.[0],
      endDate: reconDateRange.value?.[1],
    })
    Object.assign(summary, result.summary || {})
    byManager.value = result.byManager || []
  } catch (error) {
    showSettlementError(error, '获取对账汇总失败')
  } finally {
    reconLoading.value = false
  }
}

/** 对账汇总导出（前端按当前汇总结果生成 CSV，金额用元且保留两位小数） */
const handleExportReconciliation = () => {
  const header = ['经理/团队', '批次数', '明细数', '应付总额(元)', '经理已付到账(元)', '平台已打款(元)', '推广者已到账(元)']
  const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`
  const rows = byManager.value.map((row) => [
    row.managerNameSnapshot || row.managerId,
    row.batchCount,
    row.itemCount,
    formatCents(row.totalPayableCents),
    formatCents(row.fundingConfirmedCents),
    formatCents(row.paidCents),
    formatCents(row.confirmedCents),
  ])
  rows.push([
    '合计',
    summary.batchCount,
    summary.itemCount,
    formatCents(summary.totalPayableCents),
    formatCents(summary.fundingConfirmedCents),
    formatCents(summary.paidCents),
    formatCents(summary.confirmedCents),
  ])
  const csv = [header, ...rows].map((line) => line.map(escape).join(',')).join('\r\n')
  const range = reconDateRange.value?.length === 2 ? `${reconDateRange.value[0]}_${reconDateRange.value[1]}` : '全部'
  saveBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' }), `结算对账汇总_${range}.csv`)
}

onMounted(() => {
  fetchManagers()
  fetchBatchesData()
})
</script>

<style lang="scss" scoped>
.settlement-admin {
  padding: 4px;
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;

  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: #303133;
  }

  p {
    margin: 4px 0 0;
    font-size: 12px;
    color: #909399;
  }
}

.page-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.settlement-filter-bar {
  margin-bottom: 12px;
}

.filter-item {
  width: 150px;
}

.filter-search {
  width: 220px;
}

.filter-date {
  max-width: 280px;
}

.amount {
  font-variant-numeric: tabular-nums;
}

.batch-card-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.batch-card {
  padding: 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
}

.batch-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.batch-no {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  overflow-wrap: anywhere;
}

.batch-manager {
  margin: 6px 0 0;
  font-size: 12px;
  color: #606266;
  overflow-wrap: anywhere;
}

.batch-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.batch-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  span {
    font-size: 11px;
    color: #909399;
  }

  strong {
    font-size: 13px;
    color: #303133;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
}

.batch-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}

.batch-time {
  min-width: 0;
  font-size: 11px;
  color: #909399;
  overflow-wrap: anywhere;
}

.batch-detail-btn {
  flex: 0 0 auto;
  height: 44px;
  padding: 0 16px;
  font: inherit;
  font-size: 13px;
  color: #409eff;
  cursor: pointer;
  background: #ecf5ff;
  border: 1px solid #b3d8ff;
  border-radius: 8px;
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .pagination-container {
    flex-direction: column;
    align-items: center;
    gap: 6px;
    justify-content: center;
    overflow-x: auto;

    .pagination-total {
      font-size: 12px;
      color: #909399;
    }
  }
}

.recon-filter {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.recon-manager {
  width: 180px;
}

.recon-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  padding: 12px;
  margin-bottom: 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.recon-item {
  display: flex;
  flex-direction: column;
  gap: 4px;

  span {
    font-size: 12px;
    color: #909399;
  }

  strong {
    font-size: 15px;
    color: #303133;
    font-variant-numeric: tabular-nums;
  }
}
</style>
