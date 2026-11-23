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
      accept="image/jpeg,image/png,image/webp,application/pdf"
      class="voucher-field-input"
      @change="handleFileChange"
    >
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { uploadVoucher } from '../api'
import { showSettlementError } from '../utils'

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

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
// nginx client_max_body_size 为 10m，multipart 有边界与头部开销，10MB 整文件会被网关拒绝，前端留余量
const MAX_SIZE = 8 * 1024 * 1024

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
  input.value = ''
  if (!file) return
  if (!ACCEPTED.includes(file.type)) {
    ElMessage.warning('仅支持 JPG / PNG / WEBP / PDF 格式')
    return
  }
  if (file.size > MAX_SIZE) {
    ElMessage.warning('凭证文件不能超过 8MB')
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
    showSettlementError(error, '凭证上传失败')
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
