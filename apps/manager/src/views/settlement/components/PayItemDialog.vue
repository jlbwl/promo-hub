<template>
  <el-dialog
    v-model="visible"
    title="登记打款（平台 → 推广者）"
    width="92%"
    class="settle-dialog"
    align-center
    append-to-body
    :close-on-click-modal="false"
  >
    <div
      v-if="item"
      class="pay-summary"
    >
      <p class="pay-product">
        {{ item.productNameSnapshot }}
      </p>
      <p class="pay-payee">
        用户姓名：{{ item.payeeNameSnapshot || '-' }} · {{ maskPhoneText(item.payeePhoneSnapshot) }} · {{ item.payeeAccountSnapshot || '-' }}
      </p>
      <div class="pay-amounts">
        <span>应付 {{ formatCentsWithSymbol(item.payableAmountCents) }}</span>
        <span>已付 {{ formatCentsWithSymbol(item.paidAmountCents) }}</span>
        <span class="pay-remaining">剩余 {{ formatCentsWithSymbol(remaining) }}</span>
      </div>
    </div>

    <el-form
      v-if="item"
      label-position="top"
      class="settle-form"
      @submit.prevent
    >
      <el-form-item
        label="本次打款金额（元）"
        required
      >
        <el-input
          v-model="amount"
          type="number"
          min="0.01"
          step="0.01"
        >
          <template #append>
            元
          </template>
        </el-input>
        <p class="settle-hint">
          支持部分打款，累计不超过应付金额；付满后明细自动转「已打款」。
        </p>
      </el-form-item>
      <el-form-item label="打款方式">
        <el-select
          v-model="paymentMethod"
          placeholder="请选择"
        >
          <el-option
            v-for="option in PAYMENT_METHODS"
            :key="option"
            :label="option"
            :value="option"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="打款流水号">
        <el-input
          v-model="payoutVoucherNo"
          maxlength="100"
          placeholder="选填"
        />
      </el-form-item>
      <el-form-item label="打款时间">
        <el-date-picker
          v-model="paidAt"
          type="datetime"
          value-format="YYYY-MM-DD HH:mm:ss"
          placeholder="默认当前时间"
          style="width: 100%;"
        />
      </el-form-item>
      <el-form-item label="打款凭证">
        <VoucherField
          v-model="voucherId"
          :batch-id="batchId"
          scope="item_payout"
          :item-id="item.id"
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
          确认登记
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { centsToYuanInput, formatCentsWithSymbol, yuanToCents } from '@promo/shared/utils/helpers'
import type { SettlementItem } from '@promo/shared/types'
import VoucherField from '@promo/shared/components/settlement/VoucherField.vue'
import { payItem } from '../api'
import { maskPhoneText, remainingCents, showSettlementError } from '../utils'

const PAYMENT_METHODS = ['微信转账', '支付宝转账', '银行转账', '其他']

const props = defineProps<{
  modelValue: boolean
  item: SettlementItem | null
  batchId: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value),
})

const amount = ref('')
const paymentMethod = ref('')
const payoutVoucherNo = ref('')
const paidAt = ref('')
const voucherId = ref('')
const submitting = ref(false)

const remaining = computed(() => (props.item ? remainingCents(props.item) : 0))

watch(visible, (value) => {
  if (!value || !props.item) return
  amount.value = centsToYuanInput(remaining.value)
  paymentMethod.value = '微信转账'
  payoutVoucherNo.value = ''
  paidAt.value = ''
  voucherId.value = ''
})

const handleSubmit = async () => {
  if (!props.item) return
  const cents = yuanToCents(amount.value)
  if (cents === null || cents <= 0) {
    ElMessage.warning('请输入正确的打款金额（最多两位小数）')
    return
  }
  if (cents > remaining.value) {
    ElMessage.warning(`打款金额不能超过剩余应付 ${formatCentsWithSymbol(remaining.value)}`)
    return
  }
  submitting.value = true
  try {
    await payItem(props.item.id, {
      amountCents: cents,
      paymentMethod: paymentMethod.value || undefined,
      payoutVoucherNo: payoutVoucherNo.value.trim() || undefined,
      paidAt: paidAt.value || undefined,
      voucherId: voucherId.value || undefined,
    })
    ElMessage.success('打款登记成功')
    visible.value = false
    emit('success')
  } catch (error) {
    showSettlementError(error, '登记打款失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.pay-summary {
  padding: 12px;
  background: #fafafa;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}

.pay-product {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  word-break: break-all;
}

.pay-payee {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
  word-break: break-all;
}

.pay-amounts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-top: 8px;
  font-size: 13px;
  color: #606266;
  font-variant-numeric: tabular-nums;
}

.pay-remaining {
  font-weight: 600;
  color: #e6a23c;
}

.settle-form {
  margin-top: 12px;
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
