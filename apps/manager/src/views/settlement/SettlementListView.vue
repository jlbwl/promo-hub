<template>
  <div
    class="settlement-page"
    :class="{ 'has-mobile-bar': showMobileBar }"
  >
    <el-tabs
      v-model="activeTab"
      class="settlement-tabs"
      @tab-change="handleTabChange"
    >
      <!-- ===== 待结算订单 → 生成批次 ===== -->
      <el-tab-pane
        label="待结算订单"
        name="candidates"
      >
        <div class="settlement-toolbar">
          <el-input
            v-model="candidateKeyword"
            placeholder="搜索产品 / 客户 / 手机号 / 订单号"
            clearable
            class="toolbar-search"
            @keyup.enter="handleCandidateFilterChange"
            @clear="handleCandidateFilterChange"
          />
          <el-button
            type="primary"
            plain
            @click="handleCandidateFilterChange"
          >
            查询
          </el-button>
          <span class="toolbar-tip">
            经理审核通过的订单均可入批，驳回单按 0 元计入
          </span>
        </div>

        <CandidateTable
          ref="candidateTableRef"
          v-model:selected="selectedIds"
          v-model:page="candidatePagination.page"
          v-model:page-size="candidatePagination.pageSize"
          :loading="candidateLoading"
          :data="candidateList"
          :total="candidatePagination.total"
          :load-error="candidateError"
          @page-change="fetchCandidates"
        />

        <!-- 桌面端：随列表展示生成入口 -->
        <div
          v-if="!isMobile"
          class="candidate-footer"
        >
          <span class="candidate-footer-text">
            已选 {{ selectedIds.length }} 笔，合计 {{ formatCentsWithSymbol(selectedTotalCents) }}
          </span>
          <el-button
            v-if="selectedIds.length > 0"
            link
            type="primary"
            @click="clearSelection"
          >
            清空选择
          </el-button>
          <el-button
            type="primary"
            :disabled="selectedIds.length === 0"
            @click="createVisible = true"
          >
            生成结算批次
          </el-button>
        </div>
      </el-tab-pane>

      <!-- ===== 结算批次 ===== -->
      <el-tab-pane
        label="结算批次"
        name="batches"
      >
        <div class="settlement-toolbar is-wrap">
          <el-select
            v-model="batchStatus"
            placeholder="全部状态"
            clearable
            class="toolbar-select"
            @change="handleBatchFilterChange"
          >
            <el-option
              v-for="option in SETTLEMENT_BATCH_STATUS_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-input
            v-model="batchKeyword"
            placeholder="搜索批次号 / 经理"
            clearable
            class="toolbar-search"
            @keyup.enter="handleBatchFilterChange"
            @clear="handleBatchFilterChange"
          />
          <!-- 窄屏：双月区间面板固定 646px 会溢出，改为两个单日选择器 -->
          <div
            v-if="isMobile"
            class="toolbar-date-fields"
          >
            <el-date-picker
              :model-value="batchDateRange?.[0] || ''"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="开始日期"
              class="toolbar-date-field"
              :editable="false"
              popper-class="mobile-date-popper"
              @update:model-value="(value: string | null) => setBatchPeriod(0, value)"
            />
            <el-date-picker
              :model-value="batchDateRange?.[1] || ''"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="结束日期"
              class="toolbar-date-field"
              :editable="false"
              popper-class="mobile-date-popper"
              @update:model-value="(value: string | null) => setBatchPeriod(1, value)"
            />
          </div>
          <el-date-picker
            v-else
            v-model="batchDateRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            class="toolbar-date"
            @change="handleBatchFilterChange"
          />
          <el-button
            type="primary"
            plain
            @click="handleBatchFilterChange"
          >
            查询
          </el-button>
        </div>

        <BatchTable
          v-model:page="batchPagination.page"
          v-model:page-size="batchPagination.pageSize"
          :loading="batchLoading"
          :data="batchList"
          :total="batchPagination.total"
          :load-error="batchError"
          @page-change="fetchBatches"
          @view="openBatch"
        />
      </el-tab-pane>

      <!-- ===== 应缴平台（应收收款单） ===== -->
      <el-tab-pane
        label="应缴平台"
        name="receipts"
        lazy
      >
        <ReceiptList />
      </el-tab-pane>
    </el-tabs>

    <!-- 移动端底部操作区：挂在布局层，随骨架排在 Tabbar 之上 -->
    <MobileActionBar v-if="showMobileBar">
      <div class="mobile-batch-summary">
        <span>已选 {{ selectedIds.length }} 笔</span>
        <strong>{{ formatCentsWithSymbol(selectedTotalCents) }}</strong>
      </div>
      <el-button
        link
        type="primary"
        @click="clearSelection"
      >
        清空
      </el-button>
      <el-button
        type="primary"
        @click="createVisible = true"
      >
        生成批次
      </el-button>
    </MobileActionBar>

    <CreateBatchDialog
      v-model="createVisible"
      :order-ids="selectedIds"
      :total-cents="selectedTotalCents"
      @success="handleCreated"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import { SETTLEMENT_BATCH_STATUS_OPTIONS } from '@promo/shared/utils/constants'
import type { SettlementBatch, SettlementCandidate } from '@promo/shared/types'
import CandidateTable from './components/CandidateTable.vue'
import BatchTable from './components/BatchTable.vue'
import CreateBatchDialog from './components/CreateBatchDialog.vue'
import ReceiptList from './components/ReceiptList.vue'
import MobileActionBar from '@/components/MobileActionBar.vue'
import { fetchBatches as fetchBatchesApi, fetchCandidates as fetchCandidatesApi } from './api'
import { showSettlementError } from './utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const route = useRoute()
const router = useRouter()
const { isMobile } = useIsMobile()

type TabName = 'candidates' | 'batches' | 'receipts'
const initialTab: TabName =
  route.query.tab === 'batches'
    ? 'batches'
    : route.query.tab === 'receipts'
      ? 'receipts'
      : 'candidates'
const activeTab = ref<TabName>(initialTab)

// ===== 待结算订单 =====
const candidateKeyword = ref('')
const candidateLoading = ref(false)
const candidateError = ref('')
const candidateList = ref<SettlementCandidate[]>([])
const candidatePagination = reactive({ page: 1, pageSize: 10, total: 0 })
const selectedIds = ref<string[]>([])
const candidateTableRef = ref<{ clearSelection: () => void } | null>(null)
// 跨页勾选时当前页之外的行不在 candidateList 中，金额需按已加载页面缓存累计
const candidateAmountById = new Map<string, number>()

const selectedTotalCents = computed(() =>
  selectedIds.value.reduce((sum, id) => sum + (candidateAmountById.get(id) || 0), 0)
)

const showMobileBar = computed(
  () => isMobile.value && activeTab.value === 'candidates' && selectedIds.value.length > 0
)

const fetchCandidates = async () => {
  candidateLoading.value = true
  try {
    const result = await fetchCandidatesApi({
      keyword: candidateKeyword.value.trim() || undefined,
      page: candidatePagination.page,
      pageSize: candidatePagination.pageSize,
    })
    candidateList.value = result.list || []
    for (const row of candidateList.value) {
      candidateAmountById.set(row.id, Number(row.payableAmountCents) || 0)
    }
    candidatePagination.total = result.total || 0
    candidateError.value = ''
    // 防止筛选后页码越界停留在空页
    const lastPage = Math.max(1, Math.ceil(candidatePagination.total / candidatePagination.pageSize))
    if (candidatePagination.page > lastPage) {
      candidatePagination.page = lastPage
      await fetchCandidates()
    }
  } catch (error) {
    candidateError.value = showSettlementError(error, '获取待结算订单失败')
  } finally {
    candidateLoading.value = false
  }
}

const handleCandidateFilterChange = () => {
  candidatePagination.page = 1
  clearSelection()
  fetchCandidates()
}

const clearSelection = () => {
  selectedIds.value = []
  candidateTableRef.value?.clearSelection()
}

// ===== 结算批次 =====
const batchStatus = ref('')
const batchKeyword = ref('')
const batchDateRange = ref<string[] | null>(null)
const batchLoading = ref(false)
const batchError = ref('')
const batchList = ref<SettlementBatch[]>([])
const batchPagination = reactive({ page: 1, pageSize: 10, total: 0 })

const fetchBatches = async () => {
  batchLoading.value = true
  try {
    const result = await fetchBatchesApi({
      status: batchStatus.value || undefined,
      keyword: batchKeyword.value.trim() || undefined,
      startDate: batchDateRange.value?.[0],
      endDate: batchDateRange.value?.[1],
      page: batchPagination.page,
      pageSize: batchPagination.pageSize,
    })
    batchList.value = result.list || []
    batchPagination.total = result.total || 0
    batchError.value = ''
    const lastPage = Math.max(1, Math.ceil(batchPagination.total / batchPagination.pageSize))
    if (batchPagination.page > lastPage) {
      batchPagination.page = lastPage
      await fetchBatches()
    }
  } catch (error) {
    batchError.value = showSettlementError(error, '获取结算批次失败')
  } finally {
    batchLoading.value = false
  }
}

const handleBatchFilterChange = () => {
  batchPagination.page = 1
  fetchBatches()
}

// 移动端两个单日选择器共用一个区间：两端都空时清空筛选
const setBatchPeriod = (index: 0 | 1, value: string | null) => {
  const current = batchDateRange.value ? [...batchDateRange.value] : ['', '']
  current[index] = value || ''
  batchDateRange.value = current[0] || current[1] ? current : null
  handleBatchFilterChange()
}

// ===== 交互 =====
const createVisible = ref(false)

const openBatch = (row: SettlementBatch) => {
  router.push(`/settlements/${row.id}`)
}

const handleCreated = (batchId: string) => {
  clearSelection()
  router.push(`/settlements/${batchId}`)
}

const handleTabChange = (name: string | number) => {
  if (name === 'candidates') {
    fetchCandidates()
  } else if (name === 'batches') {
    fetchBatches()
  }
}

// 切换页签同步到 URL，刷新后停留在当前页签
watch(activeTab, (tab) => {
  const query = { ...route.query }
  if (tab === 'candidates') delete query.tab
  else query.tab = tab
  router.replace({ path: route.path, query })
})

// 首屏只拉当前页签的数据，切换页签时按需补拉，避免同时请求两份列表
// 应收页签由 ReceiptList 自行加载，这里不重复请求
const loadedTabs: Record<TabName, boolean> = { candidates: false, batches: false, receipts: true }

const loadTab = (tab: TabName) => {
  if (loadedTabs[tab]) return
  loadedTabs[tab] = true
  if (tab === 'candidates') fetchCandidates()
  else if (tab === 'batches') fetchBatches()
}

watch(activeTab, loadTab)

onMounted(() => {
  loadTab(activeTab.value)
})
</script>

<style lang="scss" scoped>
.settlement-page {
  padding-bottom: 8px;
}

.settlement-tabs {
  :deep(.el-tabs__header) {
    margin-bottom: 12px;
  }
}

.settlement-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;

  &.is-wrap {
    flex-wrap: wrap;
  }
}

.toolbar-search {
  max-width: 300px;
}

.toolbar-select {
  width: 140px;
}

.toolbar-date {
  max-width: 280px;
}

.toolbar-tip {
  font-size: 12px;
  color: #909399;
}

.candidate-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 12px;
}

.candidate-footer-text {
  font-size: 13px;
  color: #606266;
  font-variant-numeric: tabular-nums;
}

/* 移动端底部操作区：由 MobileActionBar 渲染到布局层，这里只保留摘要样式 */
.mobile-batch-summary {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  font-size: 12px;
  color: #909399;

  strong {
    font-size: 16px;
    color: #303133;
    font-variant-numeric: tabular-nums;
  }
}

.has-mobile-bar {
  padding-bottom: 80px;
}

@media (max-width: 768px) {
  .settlement-toolbar {
    flex-wrap: wrap;
    align-items: stretch;
  }

  .toolbar-search,
  .toolbar-select,
  .toolbar-date,
  .toolbar-date-field {
    max-width: none;
    width: 100%;
  }

  /* 起止日期上下排列，避免两个日期框在 360px 下互相挤压 */
  .toolbar-date-fields {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .settlement-toolbar .el-button {
    margin-left: 0;
  }

  .toolbar-tip {
    width: 100%;
  }
}
</style>
