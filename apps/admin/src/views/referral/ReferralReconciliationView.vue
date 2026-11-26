<template>
  <div class="referral-page">
    <div class="page-head">
      <div>
        <h3>对账与任务</h3>
        <p>校验「四余额之和 = 流水净额」；差异用户逐条列出，任务补跑按 (jobName, runKey) 幂等。</p>
      </div>
      <div class="head-actions">
        <el-button
          :loading="runningReconcile"
          @click="handleRunReconcile"
        >
          手动对账
        </el-button>
        <el-button
          type="primary"
          :loading="loading"
          @click="loadReconciliation"
        >
          刷新报表
        </el-button>
      </div>
    </div>

    <div class="summary-row">
      <el-card
        shadow="never"
        class="summary-card"
      >
        <div class="summary-label">
          差异用户
        </div>
        <div
          class="summary-value"
          :class="{ danger: mismatchCount > 0 }"
        >
          {{ mismatchCount }}
        </div>
      </el-card>
      <el-card
        shadow="never"
        class="summary-card"
      >
        <div class="summary-label">
          校验口径
        </div>
        <div class="summary-text">
          available + pending + frozen + withdrawn = 流水净额
        </div>
      </el-card>
      <el-card
        shadow="never"
        class="summary-card"
      >
        <div class="summary-label">
          结果
        </div>
        <el-tag
          :type="mismatchCount > 0 ? 'danger' : 'success'"
          size="large"
        >
          {{ mismatchCount > 0 ? '存在差异，需排查' : '全部平账' }}
        </el-tag>
      </el-card>
    </div>

    <el-table
      v-loading="loading"
      :data="mismatches"
      row-key="userId"
    >
      <el-table-column
        prop="userId"
        label="用户ID"
        min-width="150"
      />
      <el-table-column
        label="可提现"
        width="110"
      >
        <template #default="{ row }">
          ¥{{ formatCents(row.availableCents) }}
        </template>
      </el-table-column>
      <el-table-column
        label="待结算"
        width="110"
      >
        <template #default="{ row }">
          ¥{{ formatCents(row.pendingCents) }}
        </template>
      </el-table-column>
      <el-table-column
        label="冻结"
        width="110"
      >
        <template #default="{ row }">
          ¥{{ formatCents(row.frozenCents) }}
        </template>
      </el-table-column>
      <el-table-column
        label="已提现"
        width="110"
      >
        <template #default="{ row }">
          ¥{{ formatCents(row.withdrawnCents) }}
        </template>
      </el-table-column>
      <el-table-column
        label="流水净额"
        width="120"
      >
        <template #default="{ row }">
          ¥{{ formatCents(row.netCents) }}
        </template>
      </el-table-column>
      <el-table-column
        label="差额"
        width="120"
      >
        <template #default="{ row }">
          <span class="danger-text">
            ¥{{ formatCents(diffCents(row)) }}
          </span>
        </template>
      </el-table-column>
      <template #empty>
        <div class="empty">
          没有差异用户，钱包与流水平账
        </div>
      </template>
    </el-table>

    <el-card
      shadow="never"
      class="job-card"
      header="手动补跑任务"
    >
      <div class="job-form">
        <el-select
          v-model="jobName"
          class="job-select"
          placeholder="选择任务"
        >
          <el-option
            v-for="job in JOB_OPTIONS"
            :key="job.value"
            :label="job.label"
            :value="job.value"
          />
        </el-select>
        <el-input
          v-model="runKey"
          class="run-key-input"
          placeholder="runKey（可选，默认当天）"
          clearable
        />
        <el-button
          type="primary"
          :loading="runningJob"
          :disabled="!jobName"
          @click="handleRunJob"
        >
          执行任务
        </el-button>
      </div>
      <div class="muted job-tip">
        同一 runKey 成功执行过会直接跳过；手动补跑不改变幂等语义。
      </div>
    </el-card>

    <el-dialog
      v-model="jobResultVisible"
      title="任务执行结果"
      width="560px"
    >
      <pre class="job-result">{{ jobResultText }}</pre>
      <template #footer>
        <el-button
          type="primary"
          @click="jobResultVisible = false"
        >
          关闭
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { formatCents } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchReconciliation,
  runReferralJob,
  type ReconciliationMismatch,
} from './api'

const JOB_OPTIONS = [
  { label: '观察期判定 observe_check', value: 'observe_check' },
  { label: '风控复核 fraud_check', value: 'fraud_check' },
  { label: '等级重算 level_recalc', value: 'level_recalc' },
  { label: '钱包日结 wallet_settle', value: 'wallet_settle' },
  { label: '节点 2 到期 node2_expiry', value: 'node2_expiry' },
  { label: '生成提现批次 withdraw_batch_generate', value: 'withdraw_batch_generate' },
  { label: '钱包对账 wallet_reconcile', value: 'wallet_reconcile' },
  { label: '点击事件清理 invite_event_cleanup', value: 'invite_event_cleanup' },
]

const loading = ref(false)
const mismatchCount = ref(0)
const mismatches = ref<ReconciliationMismatch[]>([])

const jobName = ref('wallet_reconcile')
const runKey = ref('')
const runningJob = ref(false)
const runningReconcile = ref(false)
const jobResultVisible = ref(false)
const jobResultText = ref('')

const diffCents = (row: ReconciliationMismatch): number =>
  row.netCents - (row.availableCents + row.pendingCents + row.frozenCents + row.withdrawnCents)

const loadReconciliation = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchReconciliation(500)
    mismatchCount.value = result.mismatchCount
    mismatches.value = result.mismatches
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载对账报表失败'))
  } finally {
    loading.value = false
  }
}

const handleRunReconcile = async (): Promise<void> => {
  runningReconcile.value = true
  try {
    const result = await runReferralJob('wallet_reconcile')
    ElMessage.success(result.skipped ? '任务已跳过' : '对账任务已执行')
    await loadReconciliation()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '执行对账任务失败'))
  } finally {
    runningReconcile.value = false
  }
}

const handleRunJob = async (): Promise<void> => {
  if (!jobName.value) return
  runningJob.value = true
  try {
    const result = await runReferralJob(jobName.value, runKey.value.trim() || undefined)
    jobResultText.value = JSON.stringify(result, null, 2)
    jobResultVisible.value = true
    ElMessage.success(result.skipped ? '任务已跳过' : '任务执行完成')
    if (jobName.value === 'wallet_reconcile') await loadReconciliation()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '执行任务失败'))
  } finally {
    runningJob.value = false
  }
}

onMounted(() => {
  void loadReconciliation()
})
</script>

<style scoped>
.referral-page {
  padding: 4px;
}

.page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.page-head h3 {
  margin: 0;
  color: var(--el-text-color-primary);
}

.page-head p {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.head-actions {
  display: flex;
  gap: 8px;
}

.summary-row {
  display: grid;
  grid-template-columns: 160px 1fr 200px;
  gap: 12px;
  margin-bottom: 12px;
}

.summary-card {
  min-height: 92px;
}

.summary-label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.summary-value {
  margin-top: 6px;
  color: var(--el-color-success);
  font-size: 30px;
  font-weight: 700;
  line-height: 1.1;
}

.summary-value.danger {
  color: var(--el-color-danger);
}

.summary-text {
  margin-top: 8px;
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 20px;
  word-break: break-all;
}

.danger-text {
  color: var(--el-color-danger);
  font-weight: 600;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.empty {
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.job-card {
  margin-top: 12px;
}

.job-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.job-select {
  width: 280px;
}

.run-key-input {
  width: 240px;
}

.job-tip {
  margin-top: 8px;
}

.job-result {
  max-height: 420px;
  overflow: auto;
  margin: 0;
  padding: 12px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  word-break: break-all;
}

@media (max-width: 768px) {
  .summary-row {
    grid-template-columns: 1fr;
  }

  .head-actions {
    flex-direction: column;
  }

  .job-select,
  .run-key-input {
    width: 100%;
  }
}
</style>