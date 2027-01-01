<template>
  <div class="voucher-field">
    <div class="voucher-field-row">
      <el-button
        :loading="uploading"
        :disabled="disabled"
        @click="pickFile"
      >
        {{ modelValue ? '重新上传凭证' : uploadLabel }}
      </el-button>
      <span
        v-if="uploading"
        class="voucher-field-hint"
      >上传中…</span>
      <span
        v-else-if="fileName"
        class="voucher-field-hint is-success"
      >已上传：{{ fileName }}</span>
      <span
        v-else
        class="voucher-field-hint"
      >支持 JPG / PNG / WEBP / PDF，单张不超过 10MB</span>
    </div>
    <input
      ref="inputRef"
      type="file"
      :accept="VOUCHER_UPLOAD.accept"
      class="voucher-field-input"
      @change="handleFileChange"
    >
  </div>
</template>

<script setup lang="ts">
/**
 * 结算凭证上传（admin / manager 共用）。
 *
 * 默认走批次凭证接口；团队尾款等场景由调用方通过 `uploader` 注入自定义上传入口，
 * 按钮文案通过 `uploadLabel` 注入（管理端「代传凭证」/ 移动端「上传凭证」）。
 */
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { VOUCHER_UPLOAD } from '../../utils/constants.js'
import { uploadVoucher, showSettlementError } from '../../utils/settlement.js'

const props = withDefaults(defineProps<{
  batchId: string
  scope: 'batch_funding' | 'item_payout'
  itemId?: string
  modelValue?: string
  disabled?: boolean
  uploadLabel?: string
  /** 自定义上传入口（团队尾款打款凭证等），返回已落库的凭证 */
  uploader?: (file: File) => Promise<{ id: string; fileName: string }>
}>(), {
  itemId: '',
  modelValue: '',
  disabled: false,
  uploadLabel: '上传凭证',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const ACCEPTED: readonly string[] = VOUCHER_UPLOAD.mimeTypes
const MAX_SIZE = VOUCHER_UPLOAD.maxSize

const inputRef = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const fileName = ref('')

const pickFile = () => {
  if (props.disabled || uploading.value) return
  inputRef.value?.click()
}

const handleFileChange = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // 允许重复选择同一文件
  input.value = ''
  if (!file) return
  if (!ACCEPTED.includes(file.type)) {
    ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
    return
  }
  if (file.size > MAX_SIZE) {
    ElMessage.warning(`凭证文件不能超过 ${MAX_SIZE / 1024 / 1024}MB`)
    return
  }
  uploading.value = true
  try {
    const voucher = props.uploader
      ? await props.uploader(file)
      : await uploadVoucher(props.batchId, file, props.scope, props.itemId || undefined)
    emit('update:modelValue', voucher.id)
    fileName.value = voucher.fileName
    ElMessage.success('凭证上传成功')
  } catch (error) {
    showSettlementError(error, '凭证上传失败', 'voucher')
  } finally {
    uploading.value = false
  }
}
</script>

<style lang="scss" scoped>
.voucher-field-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.voucher-field-hint {
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
  word-break: break-all;

  &.is-success {
    color: #67c23a;
  }
}

.voucher-field-input {
  display: none;
}
</style>
