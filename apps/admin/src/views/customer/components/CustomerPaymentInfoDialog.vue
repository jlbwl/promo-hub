<template>
  <!-- 非临时收款卡：管理端只纠正收款人姓名与支付宝号码，其余字段由团队自行维护 -->
  <el-dialog
    v-model="visible"
    title="修改收款信息"
    width="420px"
    append-to-body
    destroy-on-close
    @closed="handleClosed"
  >
    <el-form label-width="90px">
      <el-form-item label="团队名称">
        <span class="readonly-text">{{ form.groupName || '--' }}</span>
      </el-form-item>
      <el-form-item label="收款人名字" required>
        <el-input
          v-model="form.contactName"
          maxlength="20"
          placeholder="请输入收款人姓名"
        />
      </el-form-item>
      <el-form-item label="支付宝号码" required>
        <el-input
          v-model="form.alipayAccount"
          maxlength="100"
          placeholder="请输入支付宝号码"
        />
      </el-form-item>
    </el-form>

    <p class="dialog-hint">
      仅调整该团队的收款人姓名与支付宝号码；团队名称、收款方式、备注与收款码仍由团队在用户端自行维护。
    </p>

    <template #footer>
      <el-button :disabled="saving" @click="visible = false">
        取消
      </el-button>
      <el-button type="primary" :loading="saving" @click="handleSubmit">
        保存
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type { CustomerItem } from '../utils'

const props = defineProps<{
  save: (id: string, payload: { contactName: string; alipayAccount: string }) => Promise<void>
}>()

const emit = defineEmits<{ success: [] }>()

const visible = ref(false)
const saving = ref(false)
const editingId = ref('')

const form = reactive({
  groupName: '',
  contactName: '',
  alipayAccount: '',
})

const open = (row: CustomerItem) => {
  editingId.value = row.id
  form.groupName = row.groupName || ''
  form.contactName = row.contactName || ''
  form.alipayAccount = row.alipayAccount || ''
  visible.value = true
}

const handleClosed = () => {
  editingId.value = ''
}

const handleSubmit = async () => {
  if (!editingId.value) return
  const contactName = form.contactName.trim()
  if (!contactName) {
    ElMessage.error('请填写收款人姓名')
    return
  }
  const alipayAccount = form.alipayAccount.trim()
  if (!alipayAccount) {
    ElMessage.error('请填写支付宝号码')
    return
  }
  saving.value = true
  try {
    await props.save(editingId.value, {
      contactName,
      alipayAccount,
    })
    ElMessage.success('收款信息已更新')
    visible.value = false
    emit('success')
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '收款信息更新失败'))
  } finally {
    saving.value = false
  }
}

defineExpose({ open })
</script>

<style scoped>
.readonly-text {
  color: var(--el-text-color-regular);
}

.dialog-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}
</style>
