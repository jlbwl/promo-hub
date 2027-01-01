<template>
  <el-dialog
    :model-value="modelValue"
    title="登记团队尾款打款"
    width="560px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <el-form
      v-if="settlement"
      label-width="100px"
    >
      <el-form-item label="结算单号">
        {{ settlement.settlementNo }}
      </el-form-item>
      <el-form-item label="团队">
        <div class="team-line">
          <span class="team-name">{{ settlement.teamNameSnapshot }}</span>
          <TeamPaymentSummary
            :team-name="settlement.teamNameSnapshot"
            :team-user-id="settlement.teamPayment?.teamUserId"
            :payment="settlement.teamPayment"
          />
        </div>
      </el-form-item>
      <el-form-item label="应打款金额">
        <strong class="amount">
          {{ formatCentsWithSymbol(settlement.netAmountCents) }}
        </strong>
        <span class="hint">必须等于快照净额，不支持部分打款</span>
      </el-form-item>
      <el-form-item
        label="打款流水号"
        required
      >
        <el-input
          v-model="voucherNo"
          maxlength="100"
          clearable
          placeholder="必填：银行/平台打款流水号，便于对账"
        />
      </el-form-item>
      <el-form-item label="打款备注">
        <el-input
          v-model="remark"
          type="textarea"
          :rows="2"
          maxlength="500"
          show-word-limit
          placeholder="选填，记录本次打款说明"
        />
      </el-form-item>
      <el-form-item
        label="打款凭证"
        required
      >
        <VoucherField
          v-model="voucherId"
          :batch-id="settlement.sourceBatchId"
          scope="batch_funding"
          upload-label="上传打款凭证"
          :uploader="uploadVoucherFile"
        />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">
        取消
      </el-button>
      <el-button
        type="success"
        :loading="submitting"
        @click="handleSubmit"
      >
        确认打款
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import type { TeamTailSettlementRecord } from '@promo/shared/types'
import VoucherField from '@promo/shared/components/settlement/VoucherField.vue'
import TeamPaymentSummary from '../../dailyOrder/components/TeamPaymentSummary.vue'
import { payTeamTailSettlement, uploadTeamTailVoucher } from '../api'
import { showSettlementError } from '../utils'

const props = defineProps<{
  modelValue: boolean
  settlement: TeamTailSettlementRecord | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

const submitting = ref(false)
const voucherNo = ref('')
const remark = ref('')
const voucherId = ref('')

const reset = () => {
  voucherNo.value = ''
  remark.value = ''
  voucherId.value = ''
  submitting.value = false
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) reset()
  }
)

const uploadVoucherFile = async (file: File) => {
  if (!props.settlement) throw new Error('结算单不存在')
  const voucher = await uploadTeamTailVoucher(props.settlement.id, file)
  return { id: voucher.id, fileName: voucher.fileName }
}

const handleSubmit = async () => {
  if (!props.settlement || submitting.value) return
  const trimmedVoucherNo = voucherNo.value.trim()
  if (!voucherId.value) {
    ElMessage.warning('请上传打款凭证')
    return
  }
  if (!trimmedVoucherNo) {
    ElMessage.warning('请填写打款流水号')
    return
  }
  submitting.value = true
  try {
    const result = await payTeamTailSettlement(props.settlement.id, {
      amountCents: props.settlement.netAmountCents,
      voucherId: voucherId.value,
      voucherNo: trimmedVoucherNo,
      remark: remark.value.trim() || undefined,
    })
    ElMessage.success(
      result.alreadyPaid
        ? '该结算单已打款，无需重复登记'
        : `打款登记成功：回写 ${result.paidOrderCount} 单尾款`
    )
    emit('success')
    emit('update:modelValue', false)
  } catch (error) {
    showSettlementError(error, '团队尾款打款登记失败', 'pay')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.team-line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: center;
  min-width: 0;
}

.team-name {
  font-weight: 600;
  color: #303133;
}

.amount {
  margin-right: 8px;
  font-size: 16px;
  color: #303133;
}

.hint {
  font-size: 12px;
  color: #909399;
}
</style>
