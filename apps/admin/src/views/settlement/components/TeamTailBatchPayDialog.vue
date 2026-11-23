<template>
  <el-dialog
    :model-value="modelValue"
    title="批量打款团队尾款"
    width="820px"
    :close-on-click-modal="false"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <template v-if="!results">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        class="tip"
      >
        共 {{ settlements.length }} 张结算单，合计 {{ (totalAmountCents / 100).toFixed(2) }} 元；每张金额固定等于各自快照净额，逐单独立事务，单笔失败不影响其他单。
      </el-alert>

      <el-form label-width="100px">
        <el-form-item label="凭证方式">
          <el-radio-group v-model="mode">
            <el-radio-button value="shared">
              共用同一凭证
            </el-radio-button>
            <el-radio-button value="item">
              每单单独凭证
            </el-radio-button>
          </el-radio-group>
        </el-form-item>

        <template v-if="mode === 'shared'">
          <el-form-item
            label="共用凭证"
            required
          >
            <label class="file-btn">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                @change="onSharedFile"
              />
              <span>{{ sharedFile ? sharedFile.name : '选择凭证文件' }}</span>
            </label>
          </el-form-item>
          <el-form-item
            label="流水号"
            required
          >
            <el-input
              v-model="sharedVoucherNo"
              maxlength="100"
              clearable
              placeholder="必填：本次批量打款的银行/平台流水号"
              style="width: 320px"
            />
          </el-form-item>
        </template>

        <el-form-item label="打款备注">
          <el-input
            v-model="remark"
            maxlength="500"
            show-word-limit
            placeholder="选填，应用到本次全部打款"
          />
        </el-form-item>
      </el-form>

      <el-table
        :data="settlements"
        size="small"
        border
        max-height="360"
      >
        <el-table-column
          prop="settlementNo"
          label="快照单号"
          width="170"
        />
        <el-table-column
          prop="teamNameSnapshot"
          label="团队"
          min-width="140"
          show-overflow-tooltip
        />
        <el-table-column label="应打款(元)" width="130" align="right">
          <template #default="{ row }">
            {{ (row.netAmountCents / 100).toFixed(2) }}
          </template>
        </el-table-column>
        <template v-if="mode === 'item'">
          <el-table-column label="凭证" width="190">
            <template #default="{ row }">
              <label class="file-btn small">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  @change="(event) => onItemFile(row, event)"
                />
                <span>{{ itemVouchers[row.id]?.fileName || '选择文件' }}</span>
              </label>
            </template>
          </el-table-column>
          <el-table-column label="流水号" width="180">
            <template #default="{ row }">
              <el-input
                :model-value="itemVouchers[row.id]?.voucherNo || ''"
                size="small"
                maxlength="100"
                placeholder="必填"
                @update:model-value="(value: string) => setItemVoucherNo(row.id, value)"
              />
            </template>
          </el-table-column>
        </template>
      </el-table>
    </template>

    <template v-else>
      <el-alert
        :type="summary.failed > 0 ? 'warning' : 'success'"
        :closable="false"
        show-icon
        class="tip"
      >
        共 {{ summary.total }} 张：打款成功 {{ summary.paid }}、已处理 {{ summary.alreadyPaid }}、失败
        {{ summary.failed }}。逐单结果如下。
      </el-alert>
      <el-table
        :data="results"
        size="small"
        border
        max-height="420"
      >
        <el-table-column
          prop="settlementNo"
          label="快照单号"
          width="170"
        />
        <el-table-column label="结果" width="110">
          <template #default="{ row }">
            <el-tag
              :type="outcomeTag(row.outcome)"
              size="small"
            >
              {{ outcomeText(row.outcome) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="message"
          label="说明"
          min-width="240"
          show-overflow-tooltip
        />
        <el-table-column label="回写尾款(元)" width="130" align="right">
          <template #default="{ row }">
            {{ row.paidTailCents ? (row.paidTailCents / 100).toFixed(2) : '-' }}
          </template>
        </el-table-column>
      </el-table>
    </template>

    <template #footer>
      <template v-if="!results">
        <el-button @click="emit('update:modelValue', false)">
          取消
        </el-button>
        <el-button
          type="success"
          :loading="submitting"
          @click="handleSubmit"
        >
          确认批量打款
        </el-button>
      </template>
      <el-button
        v-else
        type="primary"
        @click="emit('update:modelValue', false)"
      >
        关闭
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  TeamTailBatchItemResult,
  TeamTailBatchSummary,
  TeamTailSettlementRecord,
} from '@promo/shared/types'
import {
  batchPayTeamTailSettlements,
  uploadTeamTailSharedVoucher,
  uploadTeamTailVoucher,
} from '../api'
import { showSettlementError } from '../utils'

const props = defineProps<{
  modelValue: boolean
  batchId: string
  settlements: TeamTailSettlementRecord[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  success: []
}>()

interface ItemVoucher {
  voucherId: string
  voucherNo: string
  fileName: string
}

const mode = ref<'shared' | 'item'>('shared')
const sharedFile = ref<File | null>(null)
const sharedVoucherNo = ref('')
const sharedVoucherMap = ref<Record<string, string>>({})
const itemVouchers = ref<Record<string, ItemVoucher>>({})
const remark = ref('')
const submitting = ref(false)
const results = ref<TeamTailBatchItemResult[] | null>(null)
const summary = ref<TeamTailBatchSummary>({
  total: 0,
  confirmed: 0,
  closed: 0,
  paid: 0,
  alreadyPaid: 0,
  skipped: 0,
  failed: 0,
})

const totalAmountCents = computed(() =>
  props.settlements.reduce((sum, row) => sum + row.netAmountCents, 0)
)

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) {
      mode.value = 'shared'
      sharedFile.value = null
      sharedVoucherNo.value = ''
      sharedVoucherMap.value = {}
      itemVouchers.value = {}
      remark.value = ''
      submitting.value = false
      results.value = null
    }
  }
)

const onSharedFile = (event: Event) => {
  const input = event.target as HTMLInputElement
  sharedFile.value = input.files?.[0] || null
  sharedVoucherMap.value = {}
}

const ensureItemVoucher = (id: string): ItemVoucher => {
  if (!itemVouchers.value[id]) {
    itemVouchers.value[id] = { voucherId: '', voucherNo: '', fileName: '' }
  }
  return itemVouchers.value[id]
}

const setItemVoucherNo = (id: string, value: string) => {
  ensureItemVoucher(id).voucherNo = value
}

const onItemFile = async (row: TeamTailSettlementRecord, event: Event) => {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const entry = ensureItemVoucher(row.id)
  entry.fileName = file.name
  try {
    const voucher = await uploadTeamTailVoucher(row.id, file)
    entry.voucherId = voucher.id
    ElMessage.success(`${row.settlementNo} 凭证上传成功`)
  } catch (error) {
    entry.fileName = ''
    showSettlementError(error, '凭证上传失败', 'voucher')
  }
}

const outcomeText = (outcome: string): string => {
  const map: Record<string, string> = {
    confirmed: '确认成功',
    closed_no_payment: '已结案',
    paid: '打款成功',
    already_paid: '已打款',
    skipped: '跳过',
    failed: '失败',
  }
  return map[outcome] || outcome
}

const outcomeTag = (outcome: string): 'success' | 'info' | 'warning' | 'danger' => {
  if (outcome === 'paid' || outcome === 'confirmed' || outcome === 'closed_no_payment') return 'success'
  if (outcome === 'already_paid' || outcome === 'skipped') return 'info'
  if (outcome === 'failed') return 'danger'
  return 'warning'
}

const ensureSharedVoucher = async (): Promise<Record<string, string>> => {
  if (Object.keys(sharedVoucherMap.value).length > 0) return sharedVoucherMap.value
  if (!sharedFile.value) throw new Error('请选择共用凭证文件')
  const ids = props.settlements.map((row) => row.id)
  const uploaded = await uploadTeamTailSharedVoucher(props.batchId, ids, sharedFile.value)
  const map: Record<string, string> = {}
  for (const item of uploaded.items) {
    if (item.ok && item.voucherId) map[item.id] = item.voucherId
  }
  sharedVoucherMap.value = map
  return map
}

const handleSubmit = async () => {
  if (submitting.value || !props.settlements.length) return
  if (mode.value === 'shared' && !sharedVoucherNo.value.trim()) {
    ElMessage.warning('请填写共用打款流水号')
    return
  }
  submitting.value = true
  try {
    let sharedMap: Record<string, string> = {}
    if (mode.value === 'shared') {
      if (!sharedFile.value) {
        ElMessage.warning('请选择共用凭证文件')
        return
      }
      sharedMap = await ensureSharedVoucher()
    }

    const payload = {
      remark: remark.value.trim() || undefined,
      items: props.settlements.map((row) => {
        const itemVoucher = itemVouchers.value[row.id]
        return {
          id: row.id,
          amountCents: row.netAmountCents,
          voucherId:
            mode.value === 'shared' ? sharedMap[row.id] || '' : itemVoucher?.voucherId || '',
          voucherNo:
            mode.value === 'shared'
              ? sharedVoucherNo.value.trim()
              : itemVoucher?.voucherNo?.trim() || '',
        }
      }),
      ...(mode.value === 'shared'
        ? { sharedVoucher: { voucherNo: sharedVoucherNo.value.trim() } }
        : {}),
    }

    const result = await batchPayTeamTailSettlements(props.batchId, payload)
    results.value = result.results
    summary.value = result.summary
    if (result.summary.paid + result.summary.alreadyPaid > 0) emit('success')
    if (result.summary.failed === 0) {
      ElMessage.success('批量打款完成')
    } else {
      ElMessage.warning('批量打款部分失败，请查看逐单结果')
    }
  } catch (error) {
    showSettlementError(error, '批量打款失败', 'pay')
  } finally {
    submitting.value = false
  }
}
</script>

<style lang="scss" scoped>
.tip {
  margin-bottom: 12px;
}

.file-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px dashed #c0c4cc;
  border-radius: 4px;
  cursor: pointer;
  font-size: 12px;
  color: #606266;

  input {
    display: none;
  }

  &:hover {
    border-color: #409eff;
    color: #409eff;
  }

  &.small {
    padding: 2px 6px;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
