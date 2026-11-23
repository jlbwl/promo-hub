<template>
  <el-dialog
    :model-value="modelValue"
    title="调整团队尾款净额"
    width="520px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <el-form
      v-if="settlement"
      label-width="110px"
    >
      <el-form-item label="结算单号">
        {{ settlement.settlementNo }}
      </el-form-item>
      <el-form-item label="团队">
        {{ settlement.teamNameSnapshot }}
      </el-form-item>
      <el-form-item label="当前净额">
        <strong class="amount">{{ formatCentsWithSymbol(settlement.netAmountCents) }}</strong>
        <span class="hint">已含累计调整 {{ formatCentsWithSymbol(settlement.adjustmentCents) }}</span>
      </el-form-item>
      <el-form-item
        label="调整后净额"
        required
      >
        <el-input-number
          v-model="amountYuan"
          :min="-99999999"
          :max="99999999"
          :precision="2"
          :step="100"
          controls-position="right"
          style="width: 220px"
        />
        <span class="hint">单位：元，可为负数（转为挂账）</span>
      </el-form-item>
      <el-form-item
        label="调整原因"
        required
      >
        <el-input
          v-model="reason"
          type="textarea"
          :rows="3"
          maxlength="500"
          show-word-limit
          placeholder="必填：线下协商、抵扣差额等说明"
        />
      </el-form-item>
      <el-alert
        type="info"
        :closable="false"
        show-icon
      >
        调整后结算单会回到 draft，必须重新确认；已打款/已结案的单据不可调整。
      </el-alert>
    </el-form>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">
        取消
      </el-button>
      <el-button
        type="primary"
        :loading="submitting"
        @click="handleSubmit"
      >
        确认调整
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import type { TeamTailSettlementRecord } from '@promo/shared/types'
import { adjustTeamTailSettlement } from '../api'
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
const amountYuan = ref(0)
const reason = ref('')

watch(
  () => props.modelValue,
  (visible) => {
    if (visible && props.settlement) {
      amountYuan.value = props.settlement.netAmountCents / 100
      reason.value = ''
      submitting.value = false
    }
  }
)

const handleSubmit = async () => {
  if (!props.settlement || submitting.value) return
  const netAmountCents = Math.round(Number(amountYuan.value) * 100)
  if (!Number.isSafeInteger(netAmountCents)) {
    ElMessage.warning('调整后净额格式不正确')
    return
  }
  if (netAmountCents === props.settlement.netAmountCents) {
    ElMessage.warning('调整后净额与当前净额一致')
    return
  }
  if (!reason.value.trim()) {
    ElMessage.warning('请填写调整原因')
    return
  }
  submitting.value = true
  try {
    await adjustTeamTailSettlement(props.settlement.id, {
      netAmountCents,
      reason: reason.value.trim(),
    })
    ElMessage.success('调整成功，结算单已回到 draft，请重新确认')
    emit('success')
    emit('update:modelValue', false)
  } catch (error) {
    showSettlementError(error, '调整团队尾款结算单失败', 'adjust')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.amount {
  margin-right: 8px;
  font-size: 16px;
  color: #303133;
}

.hint {
  margin-left: 8px;
  font-size: 12px;
  color: #909399;
}
</style>
