<template>
  <!-- ====== 待发放 → 生成结算批次：移动端全屏 ====== -->
  <el-dialog
    v-model="dialogVisible"
    title="待发放 · 生成结算批次"
    :width="isMobile ? '100%' : '850px'"
    :fullscreen="isMobile"
    class="payment-dialog"
    body-class="payment-dialog-body"
    append-to-body
    destroy-on-close
  >
    <!-- 可入批订单列表 -->
    <div
      v-if="step === 'list'"
      v-loading="loading"
      class="payment-dialog-content"
      :class="{ 'is-mobile': isMobile }"
    >
      <el-alert
        v-if="overflowCount > 0"
        type="warning"
        :closable="false"
        show-icon
        style="margin-bottom: 12px;"
      >
        <template #title>
          可入批订单共 {{ total }} 笔，单批次上限 {{ MAX_BATCH_ITEMS }} 笔，本次将纳入前 {{ MAX_BATCH_ITEMS }} 笔，剩余 {{ overflowCount }} 笔请在下一批次处理
        </template>
      </el-alert>

      <div class="payment-summary">
        <span>共 <strong>{{ total }}</strong> 笔可入批</span>
        <span class="payment-total">
          本页合计：<strong>¥{{ pageAmount }}</strong>
        </span>
      </div>

      <p class="payment-tip">
        经理审核通过的订单均可入批，驳回单按 0 元计入；列表按页展示，生成批次时按全部可入批订单建批。生成批次后到「结算管理」向平台登记付款并上传凭证。
      </p>

      <!-- 移动端：卡片化列表 -->
      <div
        v-if="isMobile"
        class="mobile-order-list"
      >
        <div
          v-for="(row, index) in candidates"
          :key="row.id"
          class="mobile-order-card"
        >
          <div class="moc-head">
            <span class="moc-index">{{ pageStartIndex + index }}</span>
            <span class="moc-name">{{ row.productName }}</span>
            <span class="moc-price">{{ formatYuan(Number(row.payableAmountCents) / 100) }}</span>
          </div>
          <div
            v-if="row.optionLabel"
            class="moc-tags"
          >
            <el-tag
              v-if="row.optionLabel"
              size="small"
              type="info"
            >
              {{ row.optionLabel }}
            </el-tag>
          </div>
          <div class="moc-meta">
            <span>{{ row.userName || '--' }} · {{ maskPhone(row.userPhone) }}</span>
            <span>{{ formatTime(row.createdAt) }}</span>
          </div>
        </div>
        <p
          v-if="!loading && candidates.length === 0"
          class="mobile-order-empty"
        >
          暂无可入批订单
        </p>
      </div>

      <el-table
        v-else
        :data="candidates"
        border
        size="small"
        max-height="400"
        style="width: 100%;"
      >
        <el-table-column
          type="index"
          label="#"
          width="40"
        />
        <el-table-column
          prop="productName"
          label="产品名称"
          min-width="140"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <span>{{ row.productName }}</span>
            <el-tag
              v-if="row.optionLabel"
              size="small"
              type="info"
              style="margin-left: 4px;"
            >
              {{ row.optionLabel }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="userName"
          label="姓名"
          width="90"
          show-overflow-tooltip
        />
        <el-table-column
          prop="userPhone"
          label="手机号"
          width="110"
        >
          <template #default="{ row }">
            <span>{{ maskPhone(row.userPhone) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          prop="payableAmountCents"
          label="推广费"
          width="90"
          align="right"
        >
          <template #default="{ row }">
            <span style="font-weight: 600; color: #409eff;">{{ formatYuan(Number(row.payableAmountCents) / 100) }}</span>
          </template>
        </el-table-column>
        <el-table-column
          label="做单时间"
          width="130"
          align="center"
        >
          <template #default="{ row }">
            {{ formatTime(row.createdAt) }}
          </template>
        </el-table-column>
      </el-table>

      <!-- 分页：候选列表按页加载，不再一次性全量拉取 -->
      <div
        v-if="total > 0"
        class="payment-pagination"
        :class="{ 'is-mobile': isMobile }"
      >
        <template v-if="isMobile">
          <div class="payment-pagination-meta">
            <span class="payment-pagination-total">共 {{ total }} 条</span>
            <el-select
              :model-value="pageSize"
              class="payment-page-size"
              size="small"
              aria-label="每页条数"
              @change="handlePageSizeChange"
            >
              <el-option
                v-for="size in PAGE_SIZE_OPTIONS"
                :key="size"
                :label="`${size}条/页`"
                :value="size"
              />
            </el-select>
          </div>
          <el-pagination
            :current-page="page"
            :page-size="pageSize"
            :total="total"
            :pager-count="5"
            size="small"
            background
            layout="prev, pager, next"
            @current-change="handlePageChange"
          />
        </template>
        <el-pagination
          v-else
          :current-page="page"
          :page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="total"
          background
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handlePageSizeChange"
          @current-change="handlePageChange"
        />
      </div>

      <BottomActionBar
        class="payment-actions"
        fixed
      >
        <el-button @click="closeDialog">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="total === 0"
          :loading="submitting"
          @click="handleCreateBatch"
        >
          生成结算批次（{{ batchableCount }} 笔）
        </el-button>
      </BottomActionBar>
    </div>

    <!-- 批次生成成功 -->
    <div
      v-else
      class="payment-dialog-content"
      :class="{ 'is-mobile': isMobile }"
    >
      <div class="success-result">
        <el-icon
          class="success-icon"
          style="color: #67c23a; font-size: 64px;"
        >
          <SuccessFilled />
        </el-icon>
        <h3>结算批次已生成</h3>
        <p>批次号 {{ createdBatchNo }}</p>
        <p>{{ createdCount }} 笔订单 · ¥{{ createdAmount }}</p>
        <p class="success-hint">
          请到「结算管理」登记付款并上传付款凭证，审核通过后才会完成发放
        </p>
      </div>
      <BottomActionBar
        class="payment-actions is-center"
        fixed
        align="center"
      >
        <el-button @click="closeDialog">
          关闭
        </el-button>
        <el-button
          type="primary"
          @click="goToBatch"
        >
          查看批次详情
        </el-button>
      </BottomActionBar>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { SuccessFilled } from '@element-plus/icons-vue'
import { formatYuan } from '@promo/shared/utils/money'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { maskPhone, formatTime } from '../utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import BottomActionBar from '@/components/BottomActionBar.vue'
import { createBatch, fetchCandidates } from '@/views/settlement/api'
import type { SettlementCandidate } from '@promo/shared/types'

// 单批次上限与结算服务保持一致，超出部分提示用户分批处理
const MAX_BATCH_ITEMS = 500
// 汇总入批订单时的单页条数（后端单页上限 100）
const BATCH_SUM_PAGE_SIZE = 100
// 列表分页口径
const PAGE_SIZE_OPTIONS = [10, 20, 50]

const router = useRouter()
const { isMobile } = useIsMobile()

const emit = defineEmits<{
  success: []
}>()

const dialogVisible = ref(false)
const step = ref<'list' | 'success'>('list')
const candidates = ref<SettlementCandidate[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const submitting = ref(false)

const createdBatchId = ref('')
const createdBatchNo = ref('')
const createdCount = ref(0)
const createdAmount = ref('0.00')

// 幂等键在弹窗打开时生成：网络失败重试沿用同一个 key，避免重复建批
let idempotencyKey = ''

const newIdempotencyKey = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `settle_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

// 本页合计：列表分页后只统计当前页金额
const pageAmount = computed(() =>
  candidates.value.reduce((sum, item) => sum + (Number(item.payableAmountCents) || 0) / 100, 0).toFixed(2)
)

// 建批覆盖的可入批笔数（受单批次上限约束）
const batchableCount = computed(() => Math.min(total.value, MAX_BATCH_ITEMS))
const overflowCount = computed(() => Math.max(0, total.value - MAX_BATCH_ITEMS))
// 移动端序号延续分页绝对位置
const pageStartIndex = computed(() => (page.value - 1) * pageSize.value + 1)

// 拉取当前页候选订单；成功后校验页码是否越界并回退到最后一个有效页
const loadCandidates = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchCandidates({ page: page.value, pageSize: pageSize.value })
    total.value = Number(result.total) || 0
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize.value))
    if (page.value > lastPage) {
      page.value = lastPage
      // 必须等内层请求结束再复位 loading
      await loadCandidates()
      return
    }
    candidates.value = result.list || []
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取可入批订单失败'))
    dialogVisible.value = false
  } finally {
    loading.value = false
  }
}

// 建批需要订单 id 全集：仅在点击生成时按上限翻页汇总，避免打开弹窗即全量拉取
const collectBatchCandidates = async (): Promise<SettlementCandidate[]> => {
  const all: SettlementCandidate[] = []
  let current = 1
  while (all.length < MAX_BATCH_ITEMS) {
    const result = await fetchCandidates({ page: current, pageSize: BATCH_SUM_PAGE_SIZE })
    all.push(...result.list)
    if (result.list.length === 0 || all.length >= result.total) break
    current += 1
  }
  return all.slice(0, MAX_BATCH_ITEMS)
}

// 打开弹窗并加载首屏可入批订单
const open = async () => {
  step.value = 'list'
  candidates.value = []
  total.value = 0
  page.value = 1
  createdBatchId.value = ''
  createdBatchNo.value = ''
  createdCount.value = 0
  createdAmount.value = '0.00'
  idempotencyKey = newIdempotencyKey()
  dialogVisible.value = true
  await loadCandidates()
}

const handlePageChange = (nextPage: number) => {
  if (nextPage === page.value) return
  page.value = nextPage
  loadCandidates()
}

const handlePageSizeChange = (size: number) => {
  if (size === pageSize.value) return
  pageSize.value = size
  page.value = 1
  loadCandidates()
}

const handleCreateBatch = async () => {
  if (total.value === 0 || submitting.value) return

  submitting.value = true
  let batchCandidates: SettlementCandidate[]
  try {
    batchCandidates = await collectBatchCandidates()
  } catch (error) {
    submitting.value = false
    ElMessage.error(getErrorMessage(error, '获取可入批订单失败'))
    return
  }
  if (batchCandidates.length === 0) {
    submitting.value = false
    await loadCandidates()
    return
  }

  const batchAmount = batchCandidates
    .reduce((sum, item) => sum + (Number(item.payableAmountCents) || 0) / 100, 0)
    .toFixed(2)

  try {
    await ElMessageBox.confirm(
      `确认将 ${batchCandidates.length} 笔订单（合计 ¥${batchAmount}）生成结算批次？生成后到「结算管理」向平台登记付款并上传凭证。`,
      '生成结算批次',
      { confirmButtonText: '确认生成', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    submitting.value = false
    return
  }

  try {
    if (!idempotencyKey) idempotencyKey = newIdempotencyKey()
    const detail = await createBatch(
      batchCandidates.map((item) => item.id),
      '',
      idempotencyKey
    )
    createdBatchId.value = detail.batch.id
    createdBatchNo.value = detail.batch.batchNo
    createdCount.value = detail.batch.itemCount
    createdAmount.value = formatYuan(Number(detail.batch.totalPayableCents) / 100)
    step.value = 'success'
    idempotencyKey = newIdempotencyKey()
    emit('success')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '生成结算批次失败'))
    // 冲突通常意味着订单状态或占用已变化，刷新当前页避免重复提交
    await loadCandidates()
  } finally {
    submitting.value = false
  }
}

const goToBatch = () => {
  const batchId = createdBatchId.value
  closeDialog()
  if (batchId) router.push(`/settlements/${batchId}`)
}

const closeDialog = () => {
  dialogVisible.value = false
  step.value = 'list'
  candidates.value = []
  total.value = 0
  page.value = 1
}

defineExpose({ open })
</script>

<style lang="scss" scoped>
// 待发放弹窗内容
.payment-dialog-content {
  overflow: hidden;

  .payment-summary {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 16px;
    background: #f5f7fa;
    border-radius: 8px;
    margin-bottom: 16px;
    font-size: 14px;
    color: #606266;

    .payment-total {
      color: #409eff;
      font-size: 16px;
    }
  }

  .payment-tip {
    margin: -6px 0 12px;
    font-size: 12px;
    line-height: 1.6;
    color: #909399;
  }

  // 结算成功
  .success-result {
    text-align: center;
    padding: 30px 0;

    .success-icon {
      margin-bottom: 16px;
    }

    h3 {
      font-size: 20px;
      color: #303133;
      margin-bottom: 8px;
    }

    p {
      color: #909399;
      font-size: 14px;
    }

    .success-hint {
      margin-top: 12px;
      font-size: 12px;
      color: #c0c4cc;
    }
  }
}

/* 桌面端底部操作区：保持原有右对齐样式，移动端交由 BottomActionBar 统一处理 */
@media (min-width: 769px) {
  .payment-dialog-content .payment-actions {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
    margin-top: 20px;
    padding-top: 16px;
    border-top: 1px solid #ebeef5;
  }

  /* 成功页保持居中原样式 */
  .payment-dialog-content .payment-actions.is-center {
    justify-content: center;
  }
}

/* ===== 移动端：全屏流程布局 ===== */
.payment-dialog-content.is-mobile {
  display: flex;
  flex-direction: column;
  height: 100%;

  > .payment-summary,
  > .payment-tip,
  > .el-alert,
  > .payment-pagination {
    flex: none;
  }

  .success-result {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
  }
}

/* 候选列表分页：桌面端右对齐，移动端上下两行避免挤压缩放 */
.payment-pagination {
  display: flex;
  justify-content: flex-end;
  padding: 12px 0 0;

  &.is-mobile {
    flex-direction: column;
    align-items: center;
    gap: 8px;

    :deep(.el-pagination) {
      flex-wrap: nowrap;
      white-space: nowrap;
      column-gap: 2px;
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

  .payment-pagination-meta {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;

    .payment-pagination-total {
      font-size: 12px;
      color: #909399;
      white-space: nowrap;
    }

    .payment-page-size {
      width: 104px;
    }
  }
}

.mobile-order-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mobile-order-card {
  padding: 12px 14px;
  background-color: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 12px;

  .moc-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .moc-index {
    flex: none;
    min-width: 16px;
    font-size: 12px;
    color: #c0c4cc;
  }

  .moc-name {
    flex: 1;
    min-width: 0;
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    color: #303133;
    word-break: break-all;
  }

  .moc-price {
    flex: none;
    font-size: 15px;
    font-weight: 600;
    color: #409eff;
  }

  .moc-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
    padding-left: 24px;
  }

  .moc-meta {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-top: 6px;
    padding-left: 24px;
    font-size: 12px;
    color: #909399;
  }
}

.mobile-order-empty {
  padding: 40px 0;
  font-size: 14px;
  color: #909399;
  text-align: center;
}
</style>

<style lang="scss">
/* 全屏弹窗由 teleport 渲染，容器结构用全局样式控制 */
.payment-dialog.is-fullscreen {
  display: flex;
  flex-direction: column;
  margin: 0;
  overflow: hidden;
  border-radius: 0;
}

.payment-dialog.is-fullscreen .payment-dialog-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 14px 0;
}
</style>
