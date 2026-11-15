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
        v-if="truncated"
        type="warning"
        :closable="false"
        show-icon
        style="margin-bottom: 12px;"
      >
        <template #title>
          可入批订单共 {{ total }} 笔，本次仅加载 {{ candidates.length }} 笔，另有 {{ remaining }} 笔未加载，请先生成当前批次后再继续
        </template>
      </el-alert>

      <div class="payment-summary">
        <span>共 <strong>{{ candidates.length }}</strong> 笔可入批</span>
        <span class="payment-total">
          合计：<strong>¥{{ totalAmount }}</strong>
        </span>
      </div>

      <p class="payment-tip">
        仅展示已通过 / 待发放、已填写收款账号且未加入批次的订单；生成批次后需到「结算管理」登记付款并上传凭证。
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
            <span class="moc-index">{{ index + 1 }}</span>
            <span class="moc-name">{{ row.productName }}</span>
            <span class="moc-price">{{ formatAmount(row.productPrice) }}</span>
          </div>
          <div
            v-if="row.optionLabel || row.fundAccount"
            class="moc-tags"
          >
            <el-tag
              v-if="row.optionLabel"
              size="small"
              type="info"
            >
              {{ row.optionLabel }}
            </el-tag>
            <el-tag
              v-if="row.fundAccount"
              size="small"
              type="primary"
              plain
            >
              {{ row.fundAccount }}
            </el-tag>
          </div>
          <div class="moc-meta">
            <span>{{ row.userName || '--' }} · {{ maskPhone(row.userPhone) }}</span>
            <span>{{ formatTime(row.createdAt) }}</span>
          </div>
        </div>
        <p
          v-if="candidates.length === 0"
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
          prop="fundAccount"
          label="收款账号"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column
          prop="productPrice"
          label="推广费"
          width="80"
          align="right"
        >
          <template #default="{ row }">
            <span style="font-weight: 600; color: #409eff;">{{ formatAmount(row.productPrice) }}</span>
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

      <BottomActionBar
        class="payment-actions"
        fixed
      >
        <el-button @click="closeDialog">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="candidates.length === 0"
          :loading="submitting"
          @click="handleCreateBatch"
        >
          生成结算批次（{{ candidates.length }} 笔）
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
import { getErrorMessage } from '@promo/shared/utils/errors'
import { maskPhone, formatTime } from '../utils'
import { useIsMobile } from '@/composables/useIsMobile'
import BottomActionBar from '@/components/BottomActionBar.vue'
import { createBatch, fetchCandidates } from '@/views/settlement/api'
import type { SettlementCandidate } from '@promo/shared/types'

// 单批次上限与结算服务保持一致，超出部分提示用户分批处理
const MAX_BATCH_ITEMS = 500
const CANDIDATE_PAGE_SIZE = 100

const router = useRouter()
const { isMobile } = useIsMobile()

const emit = defineEmits<{
  success: []
}>()

const dialogVisible = ref(false)
const step = ref<'list' | 'success'>('list')
const candidates = ref<SettlementCandidate[]>([])
const total = ref(0)
const truncated = ref(false)
const remaining = ref(0)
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

const formatAmount = (value: number): string => (Number(value) || 0).toFixed(2)

const totalAmount = computed(() =>
  candidates.value.reduce((sum, item) => sum + (Number(item.productPrice) || 0), 0).toFixed(2)
)

// 分页拉取全部可入批订单，最多加载一个批次的容量
const loadCandidates = async () => {
  loading.value = true
  try {
    const loaded: SettlementCandidate[] = []
    let page = 1
    let all = 0
    while (loaded.length < MAX_BATCH_ITEMS) {
      const result = await fetchCandidates({ page, pageSize: CANDIDATE_PAGE_SIZE })
      all = result.total
      loaded.push(...result.list)
      if (loaded.length >= all || result.list.length === 0) break
      page += 1
    }
    candidates.value = loaded.slice(0, MAX_BATCH_ITEMS)
    total.value = all
    truncated.value = all > candidates.value.length
    remaining.value = Math.max(0, all - candidates.value.length)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '获取可入批订单失败'))
    dialogVisible.value = false
  } finally {
    loading.value = false
  }
}

// 打开弹窗并加载可入批订单
const open = async () => {
  step.value = 'list'
  candidates.value = []
  total.value = 0
  truncated.value = false
  remaining.value = 0
  createdBatchId.value = ''
  createdBatchNo.value = ''
  createdCount.value = 0
  createdAmount.value = '0.00'
  idempotencyKey = newIdempotencyKey()
  dialogVisible.value = true
  await loadCandidates()
}

const handleCreateBatch = async () => {
  if (candidates.value.length === 0) return

  try {
    await ElMessageBox.confirm(
      `确认将 ${candidates.value.length} 笔订单（合计 ¥${totalAmount.value}）生成结算批次？生成后需登记付款并上传凭证。`,
      '生成结算批次',
      { confirmButtonText: '确认生成', cancelButtonText: '取消', type: 'warning' }
    )
  } catch {
    return
  }

  submitting.value = true
  try {
    if (!idempotencyKey) idempotencyKey = newIdempotencyKey()
    const detail = await createBatch(
      candidates.value.map((item) => item.id),
      '',
      idempotencyKey
    )
    createdBatchId.value = detail.batch.id
    createdBatchNo.value = detail.batch.batchNo
    createdCount.value = detail.batch.itemCount
    createdAmount.value = formatAmount(Number(detail.batch.totalPayableCents) / 100)
    step.value = 'success'
    idempotencyKey = newIdempotencyKey()
    emit('success')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '生成结算批次失败'))
    // 冲突通常意味着订单状态或占用已变化，刷新列表避免重复提交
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
  truncated.value = false
  remaining.value = 0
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
  > .el-alert {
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
