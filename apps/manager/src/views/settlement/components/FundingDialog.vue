<template>
  <el-dialog
    v-model="visible"
    title="登记付款（经理 → 平台）"
    width="92%"
    class="settle-dialog"
    align-center
    append-to-body
    :close-on-click-modal="false"
  >
    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="登记后需平台复核确认收款，复核通过后才能向推广者登记打款。"
    />

    <el-form
      label-position="top"
      class="settle-form"
      @submit.prevent
    >
      <el-form-item label="应付总额">
        <div class="settle-amount">
          {{ formatCentsWithSymbol(batch.totalPayableCents) }}
        </div>
        <p class="settle-hint">
          付款金额需与应付总额一致（{{ batch.itemCount }} 笔明细），金额由系统快照计算，不可修改。
        </p>
      </el-form-item>
      <el-form-item
        label="付款账户摘要"
        required
      >
        <el-input
          v-model="fundingAccount"
          maxlength="200"
          placeholder="如：招商银行 6225****1234 / 微信转账 张经理"
        />
      </el-form-item>
      <el-form-item label="付款流水号">
        <el-input
          v-model="fundingVoucherNo"
          maxlength="100"
          placeholder="选填，便于平台核对"
        />
      </el-form-item>
      <el-form-item label="付款凭证">
        <VoucherField
          v-model="voucherId"
          :batch-id="batch.id"
          scope="batch_funding"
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
          提交登记
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import type { SettlementBatch } from '@promo/shared/types'
import VoucherField from './VoucherField.vue'
import { registerFunding } from '../api'
import { showSettlementError } from '../utils'

const props = defineProps<{
  modelValue: boolean
  batch: SettlementBatch
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const fundingAccount = ref('')
const fundingVoucherNo = ref('')
const voucherId = ref('')
const submitting = ref(false)

watch(visible, (value) => {
  if (!value) return
  fundingAccount.value = ''
  fundingVoucherNo.value = ''
  voucherId.value = ''
})

const handleSubmit = async () => {
  if (!fundingAccount.value.trim()) {
    ElMessage.warning('请填写付款账户摘要')
    return
  }
  submitting.value = true
  try {
    await registerFunding(props.batch.id, {
      amountCents: props.batch.totalPayableCents,
      fundingAccount: fundingAccount.value.trim(),
      fundingVoucherNo: fundingVoucherNo.value.trim() || undefined,
      voucherId: voucherId.value || undefined,
    })
    ElMessage.success('付款登记成功，待平台复核')
    visible.value = false
    emit('success')
  } catch (error) {
    showSettlementError(error, '登记付款失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.settle-form {
  margin-top: 12px;
}

.settle-amount {
  font-size: 22px;
  font-weight: 600;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.settle-hint {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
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
