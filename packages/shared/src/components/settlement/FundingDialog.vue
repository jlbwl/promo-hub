<template>
  <el-dialog
    v-model="visible"
    :title="texts.title"
    :width="mobile ? '92%' : '520px'"
    :class="mobile ? 'settle-dialog' : undefined"
    align-center
    append-to-body
    :close-on-click-modal="false"
  >
    <el-alert
      type="info"
      :closable="false"
      show-icon
      :title="texts.alert"
    />

    <el-form
      label-position="top"
      class="settle-form"
      @submit.prevent="handleSubmit"
    >
      <el-form-item label="应付总额">
        <div class="settle-amount">
          {{ formatCentsWithSymbol(batch.totalPayableCents) }}
        </div>
        <p class="settle-hint">
          {{ texts.amountHint(batch.itemCount) }}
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
          @keyup.enter="handleSubmit"
        />
      </el-form-item>
      <el-form-item label="付款流水号">
        <el-input
          v-model="fundingVoucherNo"
          maxlength="100"
          :placeholder="texts.voucherNoPlaceholder"
          @keyup.enter="handleSubmit"
        />
      </el-form-item>
      <el-form-item :label="texts.voucherLabel">
        <VoucherField
          v-model="voucherId"
          :batch-id="batch.id"
          scope="batch_funding"
          :upload-label="texts.voucherUploadLabel"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <div :class="{ 'settle-dialog-footer': mobile }">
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
/**
 * 登记「经理 → 平台」付款（admin / manager 共用）。
 *
 * 两端只有文案与移动端布局不同：文案通过 `texts` 注入（缺省为管理端措辞，
 * 管理端可代经理补录），移动端差异（92% 宽度、settle-dialog 类、等宽页脚按钮）
 * 由 `mobile` 开启。
 */
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCentsWithSymbol } from '../../utils/helpers.js'
import type { SettlementBatch } from '../../types/index.js'
import VoucherField from './VoucherField.vue'
import { registerFunding, showSettlementError } from '../../utils/settlement.js'

interface FundingDialogTexts {
  title: string
  alert: string
  /** 应付总额说明，需要拼入明细笔数 */
  amountHint: (itemCount: number) => string
  voucherLabel: string
  voucherUploadLabel: string
  voucherNoPlaceholder: string
  successMessage: string
}

/** 缺省文案 = 管理端（可代录）措辞 */
const DEFAULT_TEXTS: FundingDialogTexts = {
  title: '登记经理付款（可代录）',
  alert: '管理员可代经理补录付款；登记后仍需复核确认收款，未复核前不能登记打款。',
  amountHint: (itemCount) =>
    `付款金额必须等于批次应付总额（${itemCount} 笔明细），金额由系统快照计算。`,
  voucherLabel: '付款凭证（代传）',
  voucherUploadLabel: '代传凭证',
  voucherNoPlaceholder: '选填',
  successMessage: '付款登记成功，待复核',
}

const props = withDefaults(defineProps<{
  modelValue: boolean
  batch: SettlementBatch
  /** 端侧文案覆盖，未覆盖的键回退到管理端措辞 */
  texts?: Partial<FundingDialogTexts>
  /** 移动端布局（宽度、settle-dialog 类、等宽页脚按钮） */
  mobile?: boolean
}>(), {
  texts: () => ({}),
  mobile: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

const texts = computed<FundingDialogTexts>(() => ({ ...DEFAULT_TEXTS, ...props.texts }))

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
    ElMessage.success(texts.value.successMessage)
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
