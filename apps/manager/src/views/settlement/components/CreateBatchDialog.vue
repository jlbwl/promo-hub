<template>
  <el-dialog
    v-model="visible"
    title="生成结算批次"
    width="92%"
    class="settle-dialog"
    align-center
    append-to-body
    :close-on-click-modal="false"
  >
    <div class="create-summary">
      <p>已选订单：<strong>{{ orderIds.length }}</strong> 笔</p>
      <p>应付总额：<strong class="create-amount">{{ formatCentsWithSymbol(totalCents) }}</strong></p>
      <p class="create-hint">
        金额由订单推广费快照生成：合格单按全额，驳回单按 0 元；生成后不可修改，同一订单只能存在于一个活动批次。生成后仅需经理向平台交款，全 0 批次直接标记「无需付款」。
      </p>
    </div>

    <el-form
      label-position="top"
      @submit.prevent
    >
      <el-form-item label="批次备注">
        <el-input
          v-model="remark"
          type="textarea"
          :rows="3"
          maxlength="500"
          show-word-limit
          placeholder="选填，如：11 月上半月第一批"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <div class="settle-dialog-footer">
        <el-button @click="visible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="submitting"
          @click="handleSubmit"
        >
          确认生成
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import { createBatch } from '../api'
import { showSettlementError } from '../utils'

const props = defineProps<{
  modelValue: boolean
  orderIds: string[]
  totalCents: number
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: [batchId: string]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const remark = ref('')
const submitting = ref(false)
// 幂等键在弹窗打开时生成：失败重试沿用同一个 key，避免重复建批
let idempotencyKey = ''

const newIdempotencyKey = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `settle_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

watch(visible, (value) => {
  if (!value) return
  remark.value = ''
  idempotencyKey = newIdempotencyKey()
})

const handleSubmit = async () => {
  if (props.orderIds.length === 0) {
    ElMessage.warning('请先选择订单')
    return
  }
  if (!idempotencyKey) idempotencyKey = newIdempotencyKey()
  submitting.value = true
  try {
    const detail = await createBatch(props.orderIds, remark.value.trim(), idempotencyKey)
    ElMessage.success(detail.replayed ? '批次已存在，正在打开' : '批次创建成功')
    visible.value = false
    emit('success', detail.batch.id)
  } catch (error) {
    showSettlementError(error, '创建批次失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.create-summary {
  padding: 12px;
  margin-bottom: 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;

  p {
    margin: 0 0 4px;
    font-size: 13px;
    color: #606266;
  }
}

.create-amount {
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.create-hint {
  margin-bottom: 0 !important;
  font-size: 12px !important;
  line-height: 1.5;
  color: #909399 !important;
}

.settle-dialog-footer {
  display: flex;
  gap: 10px;

  :deep(.el-button) {
    flex: 1;
    min-height: 44px;
    margin-left: 0;
  }
}
</style>
