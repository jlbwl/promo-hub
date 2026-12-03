<template>
  <div
    ref="pageRef"
    class="referral-page"
  >
    <!-- 移动端下拉刷新指示器（桌面端隐藏） -->
    <div
      class="pull-refresh"
      :style="{ height: `${offset}px` }"
    >
      <span v-if="offset > 0">{{ hintText }}</span>
    </div>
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
          class="desktop-only"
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

    <el-card
      shadow="never"
      class="shadow-card"
    >
      <template #header>
        <div class="shadow-header">
          <div>
            <span class="shadow-title">影子期逐单核验</span>
            <span class="muted shadow-tip">按快照重算应发金额，与实际影子流水逐笔比对</span>
          </div>
          <div class="shadow-actions">
            <el-date-picker
              v-model="shadowRange"
              type="daterange"
              value-format="YYYY-MM-DD"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              class="shadow-range"
            />
            <el-button
              type="primary"
              :loading="shadowLoading"
              @click="loadShadowReport"
            >
              核验
            </el-button>
          </div>
        </div>
      </template>

      <template v-if="shadowReport">
        <div class="shadow-summary">
          <el-tag
            :type="shadowTagType"
            size="large"
          >
            {{ shadowStatusText }}
          </el-tag>
          <span>当前模式：<strong>{{ modeText }}</strong></span>
          <span>
            影子流水 <strong>{{ shadowReport.recordCount }}</strong> 笔，合计 ¥{{
              formatCents(shadowReport.amountCents)
            }}
          </span>
          <span>
            重算一致 {{ shadowReport.checkedCount - shadowReport.mismatchCount }}/{{
              shadowReport.checkedCount
            }}
          </span>
          <span
            v-if="shadowReport.liveModeCount > 0"
            class="danger-text"
          >
            同期实盘流水 {{ shadowReport.liveModeCount }} 笔
          </span>
          <span
            v-if="shadowReport.truncated"
            class="muted"
          >
            已达单次核验上限，请缩小日期范围
          </span>
        </div>

        <el-table
          v-if="shadowReport.mismatches.length > 0"
          :data="shadowReport.mismatches"
          row-key="recordId"
          class="shadow-table"
        >
          <el-table-column
            prop="orderId"
            label="订单"
            min-width="150"
          />
          <el-table-column
            prop="userId"
            label="用户"
            min-width="150"
          />
          <el-table-column
            label="类型"
            width="100"
          >
            <template #default="{ row }">
              {{ shadowTypeText(row.type) }}
            </template>
          </el-table-column>
          <el-table-column
            label="流水金额"
            width="120"
          >
            <template #default="{ row }">
              ¥{{ formatCents(row.amountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            label="应发金额"
            width="120"
          >
            <template #default="{ row }">
              {{ row.expectedCents === null ? '—' : `¥${formatCents(row.expectedCents)}` }}
            </template>
          </el-table-column>
          <el-table-column
            label="差额"
            width="110"
          >
            <template #default="{ row }">
              {{ row.diffCents === null ? '—' : `¥${formatCents(row.diffCents)}` }}
            </template>
          </el-table-column>
          <el-table-column
            prop="reason"
            label="原因"
            min-width="180"
          />
        </el-table>

        <div
          v-if="
            shadowReport.mismatchCount === 0 &&
            shadowReport.liveModeCount === 0 &&
            shadowReport.recordCount > 0
          "
          class="shadow-empty"
        >
          区间内每笔影子流水金额与快照重算一致
        </div>

        <el-table
          v-if="shadowReport.liveModeRecords.length > 0"
          :data="shadowReport.liveModeRecords"
          row-key="id"
          class="shadow-table"
        >
          <el-table-column
            prop="orderId"
            label="同期实盘流水订单"
            min-width="170"
          />
          <el-table-column
            prop="userId"
            label="用户"
            min-width="150"
          />
          <el-table-column
            label="类型"
            width="100"
          >
            <template #default="{ row }">
              {{ shadowTypeText(row.type) }}
            </template>
          </el-table-column>
          <el-table-column
            label="金额"
            width="110"
          >
            <template #default="{ row }">
              ¥{{ formatCents(row.amountCents) }}
            </template>
          </el-table-column>
          <el-table-column
            prop="createdAt"
            label="产生时间"
            min-width="170"
          />
        </el-table>
      </template>
      <div
        v-else
        class="shadow-empty"
      >
        选择日期范围后核验影子流水
      </div>
    </el-card>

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
        label="关联订单"
        min-width="200"
      >
        <template #default="{ row }">
          <span v-if="row.orderIds?.length">{{ row.orderIds.join('、') }}</span>
          <span
            v-else
            class="muted"
          >无订单流水</span>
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
import { computed, onMounted, ref } from 'vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { ElMessage } from 'element-plus'
import { formatCents } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  fetchReconciliation,
  fetchShadowReport,
  runReferralJob,
  type ReconciliationMismatch,
  type ShadowReportResult,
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

const beijingDateKey = (offsetDays = 0): string =>
  new Date(Date.now() + 8 * 60 * 60 * 1000 - offsetDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
const shadowRange = ref<[string, string] | null>([beijingDateKey(13), beijingDateKey()])
const shadowLoading = ref(false)
const shadowReport = ref<ShadowReportResult | null>(null)

const SHADOW_STATUS_TEXT: Record<ShadowReportResult['status'], string> = {
  ok: '逐单一致',
  mismatch: '金额不一致',
  live_detected: '影子期出现实盘流水',
  no_data: '区间内无影子流水',
}
const SHADOW_STATUS_TAG: Record<ShadowReportResult['status'], 'success' | 'danger' | 'warning' | 'info'> = {
  ok: 'success',
  mismatch: 'danger',
  live_detected: 'danger',
  no_data: 'info',
}
const MODE_TEXT: Record<ShadowReportResult['mode'], string> = {
  off: '关闭',
  shadow: '影子',
  live: '实盘',
}
const shadowStatusText = computed(() =>
  shadowReport.value ? SHADOW_STATUS_TEXT[shadowReport.value.status] : ''
)
const shadowTagType = computed(() =>
  shadowReport.value ? SHADOW_STATUS_TAG[shadowReport.value.status] : 'info'
)
const modeText = computed(() => (shadowReport.value ? MODE_TEXT[shadowReport.value.mode] : '—'))
const shadowTypeText = (type: string): string =>
  type === 'referral_share' ? '订单分成' : type === 'invite_node2' ? '节点2奖励' : type

const loadShadowReport = async (): Promise<void> => {
  if (!shadowRange.value?.[0] || !shadowRange.value?.[1]) {
    ElMessage.warning('请选择核验日期范围')
    return
  }
  shadowLoading.value = true
  try {
    shadowReport.value = await fetchShadowReport({
      startDate: shadowRange.value[0],
      endDate: shadowRange.value[1],
    })
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载影子核验报告失败'))
  } finally {
    shadowLoading.value = false
  }
}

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

// 移动端下拉刷新：复用 loadReconciliation（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(loadReconciliation, pageRef)

onMounted(() => {
  void loadReconciliation()
  void loadShadowReport()
})
</script>

<style scoped>
.referral-page {
  padding: 4px;
}

/* 移动端下拉刷新指示器（桌面端隐藏） */
.pull-refresh {
  display: none;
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

.shadow-card {
  margin-bottom: 12px;
}

.shadow-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.shadow-title {
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.shadow-tip {
  margin-left: 8px;
}

.shadow-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.shadow-range {
  max-width: 280px;
}

.shadow-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  align-items: center;
  margin-bottom: 12px;
  font-size: 13px;
}

.shadow-table {
  margin-top: 8px;
}

.shadow-empty {
  padding: 12px 0;
  color: var(--el-text-color-secondary);
  font-size: 13px;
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
  .desktop-only {
    display: none;
  }

  .pull-refresh {
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    transition: height 0.2s ease;
  }

  .summary-row {
    grid-template-columns: 1fr;
  }

  .head-actions {
    flex-direction: column;
  }

  .shadow-actions {
    width: 100%;
    flex-direction: column;
    align-items: stretch;
  }

  .shadow-range {
    max-width: none;
    width: 100%;
  }

  .job-select,
  .run-key-input {
    width: 100%;
  }
}
</style>