<template>
  <!-- 非临时收款卡：管理端只纠正收款方式与收款人姓名，其余字段由团队自行维护 -->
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
      <el-form-item label="收款方式" required>
        <el-select v-model="form.payMethod" style="width: 100%">
          <el-option
            v-for="item in PAY_METHOD_OPTIONS"
            :key="item.value"
            :label="item.label"
            :value="item.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="accountLabel" required>
        <el-input
          v-model="form.cardNo"
          maxlength="64"
          :placeholder="accountPlaceholder"
        />
      </el-form-item>
    </el-form>

    <p class="dialog-hint">
      仅调整该团队的收款方式、收款人姓名与收款账号；团队名称、收款码与状态仍由团队在用户端自行维护。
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
import { computed, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { getErrorMessage } from '@promo/shared/utils/errors'
import { PAY_METHOD_OPTIONS, type CustomerItem } from '../utils'

/** 收款账号在不同收款方式下的叫法，与用户端填写口径保持一致 */
const ACCOUNT_LABELS: Record<string, { label: string; placeholder: string }> = {
  alipay: { label: '支付宝账号', placeholder: '请输入支付宝账号（手机号或邮箱）' },
  wechat: { label: '微信号', placeholder: '请输入微信号' },
  usdt: { label: 'USDT 钱包地址', placeholder: '请输入 USDT 钱包地址' },
}

const props = defineProps<{
  save: (
    id: string,
    payload: { payMethod: string; contactName: string; cardNo: string }
  ) => Promise<void>
}>()

const emit = defineEmits<{ success: [] }>()

const visible = ref(false)
const saving = ref(false)
const editingId = ref('')

const form = reactive({
  groupName: '',
  contactName: '',
  payMethod: 'alipay',
  cardNo: '',
})

const accountLabel = computed(
  () => ACCOUNT_LABELS[form.payMethod]?.label || '收款账号'
)
const accountPlaceholder = computed(
  () => ACCOUNT_LABELS[form.payMethod]?.placeholder || '请输入收款账号'
)

const open = (row: CustomerItem) => {
  editingId.value = row.id
  form.groupName = row.groupName || ''
  form.contactName = row.contactName || ''
  form.payMethod = row.payMethod || 'alipay'
  form.cardNo = row.cardNo || ''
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
  const cardNo = form.cardNo.trim()
  if (!cardNo) {
    ElMessage.error(`请填写${accountLabel.value}`)
    return
  }
  saving.value = true
  try {
    await props.save(editingId.value, {
      payMethod: form.payMethod,
      contactName,
      cardNo,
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
