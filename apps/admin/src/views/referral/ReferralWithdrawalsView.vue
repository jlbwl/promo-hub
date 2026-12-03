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
        <h3>提现与批次</h3>
        <p>审核支付宝提现申请、登记打款、生成打款批次并导出明细；批次导出只含账号掩码。</p>
      </div>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="activeTab === 'applications' ? loadApplications() : loadBatches()"
      >
        刷新
      </el-button>
    </div>

    <el-tabs v-model="activeTab">
      <el-tab-pane
        label="提现申请"
        name="applications"
      >
        <div class="filter-bar">
          <el-select
            v-model="status"
            class="status-select"
            @change="handleFilter"
          >
            <el-option
              v-for="option in STATUS_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-input
            v-model="keyword"
            class="keyword-input"
            placeholder="用户ID / 姓名 / 手机号"
            clearable
            @keyup.enter="handleFilter"
            @clear="handleFilter"
          />
          <el-button
            type="primary"
            @click="handleFilter"
          >
            搜索
          </el-button>
        </div>

        <el-table
          v-loading="loading"
          :data="applications"
          row-key="id"
          class="desktop-only"
        >
          <el-table-column
            label="申请时间"
            width="150"
          >
            <template #default="{ row }">
              {{ formatTime(row.appliedAt) }}
            </template>
          </el-table-column>
          <el-table-column
            label="用户"
            min-width="150"
          >
            <template #default="{ row }">
              <div>{{ row.name || '—' }}</div>
              <div class="muted">
                {{ row.phone || '—' }} · {{ row.userId }}
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="金额"
            width="110"
          >
            <template #default="{ row }">
              <span class="amount">¥{{ row.amountYuan }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="100"
          >
            <template #default="{ row }">
              <el-tag
                size="small"
                :type="WITHDRAW_STATUS_TAGS[row.status] || 'info'"
              >
                {{ WITHDRAW_STATUS_LABELS[row.status] || row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="收款账户"
            min-width="190"
          >
            <template #default="{ row }">
              <div>{{ row.payMethod || '—' }}</div>
              <div class="muted">
                {{ row.accountName }} · {{ row.accountNoMasked }}
              </div>
              <el-button
                link
                type="primary"
                size="small"
                @click="handleRevealAccount(row)"
              >
                查看账号
              </el-button>
            </template>
          </el-table-column>
          <el-table-column
            label="批次 / 审核"
            min-width="160"
          >
            <template #default="{ row }">
              <div
                v-if="row.batchId"
                class="muted"
              >
                批次：{{ row.batchId }}
              </div>
              <div
                v-if="row.reviewedBy"
                class="muted"
              >
                {{ row.reviewedBy }} {{ formatTime(row.reviewedAt || '') }}
              </div>
              <div
                v-if="row.failReason"
                class="danger-text"
              >
                {{ row.failReason }}
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="200"
            fixed="right"
          >
            <template #default="{ row }">
              <template v-if="row.status === 'applied'">
                <el-button
                  link
                  type="success"
                  @click="handleApprove(row)"
                >
                  通过
                </el-button>
                <el-button
                  link
                  type="danger"
                  @click="handleReject(row)"
                >
                  驳回
                </el-button>
              </template>
              <template v-else-if="row.status === 'approved'">
                <el-button
                  link
                  type="primary"
                  @click="handlePaid(row)"
                >
                  登记打款
                </el-button>
                <el-button
                  link
                  type="danger"
                  @click="handleFailed(row)"
                >
                  打款失败
                </el-button>
              </template>
              <span
                v-else
                class="muted"
              >—</span>
            </template>
          </el-table-column>
          <template #empty>
            <div class="empty">
              没有符合条件的提现申请
            </div>
          </template>
        </el-table>

        <div
          v-loading="loading"
          class="mobile-list"
        >
          <article
            v-for="row in applications"
            :key="row.id"
            class="withdraw-card"
          >
            <div class="card-head">
              <el-tag
                size="small"
                :type="WITHDRAW_STATUS_TAGS[row.status] || 'info'"
              >
                {{ WITHDRAW_STATUS_LABELS[row.status] || row.status }}
              </el-tag>
              <span class="amount">¥{{ row.amountYuan }}</span>
            </div>
            <div class="card-line">
              {{ row.name || '—' }} · {{ row.phone || '—' }}
            </div>
            <div class="card-line">
              {{ row.payMethod || '—' }} · {{ row.accountName }}
            </div>
            <div class="card-line muted">
              {{ row.accountNoMasked }} · {{ formatTime(row.appliedAt) }}
            </div>
            <div
              v-if="row.failReason"
              class="card-line danger-text"
            >
              {{ row.failReason }}
            </div>
            <div class="card-actions">
              <el-button
                size="small"
                @click="handleRevealAccount(row)"
              >
                查看账号
              </el-button>
              <template v-if="row.status === 'applied'">
                <el-button
                  size="small"
                  type="success"
                  @click="handleApprove(row)"
                >
                  通过
                </el-button>
                <el-button
                  size="small"
                  type="danger"
                  @click="handleReject(row)"
                >
                  驳回
                </el-button>
              </template>
              <template v-else-if="row.status === 'approved'">
                <el-button
                  size="small"
                  type="primary"
                  @click="handlePaid(row)"
                >
                  登记打款
                </el-button>
                <el-button
                  size="small"
                  type="danger"
                  @click="handleFailed(row)"
                >
                  打款失败
                </el-button>
              </template>
            </div>
          </article>
          <div
            v-if="!loading && applications.length === 0"
            class="empty"
          >
            没有符合条件的提现申请
          </div>
        </div>

        <div
          v-if="applicationTotal > 0"
          class="pagination"
        >
          <el-pagination
            v-model:current-page="applicationPage"
            :page-size="pageSize"
            :total="applicationTotal"
            layout="total, prev, pager, next"
            @current-change="loadApplications"
          />
        </div>
      </el-tab-pane>

      <el-tab-pane
        label="打款批次"
        name="batches"
      >
        <div class="filter-bar">
          <el-date-picker
            v-model="batchDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="结算日期"
            class="date-picker"
          />
          <el-button
            type="primary"
            :loading="creatingBatch"
            @click="handleCreateBatch"
          >
            生成批次
          </el-button>
          <span class="muted">
            批次日：{{ batchDaysText || '以全局参数为准' }}；非批次日会被拒绝
          </span>
        </div>

        <el-table
          v-loading="loading"
          :data="batches"
          row-key="id"
        >
          <el-table-column
            prop="batchNo"
            label="批次号"
            min-width="150"
          />
          <el-table-column
            prop="settleDate"
            label="结算日期"
            width="120"
          />
          <el-table-column
            label="人数"
            width="80"
          >
            <template #default="{ row }">
              {{ row.userCount }}
            </template>
          </el-table-column>
          <el-table-column
            label="金额"
            width="120"
          >
            <template #default="{ row }">
              <span class="amount">¥{{ row.totalYuan }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="100"
          >
            <template #default="{ row }">
              <el-tag size="small">
                {{ BATCH_STATUS_LABELS[row.status] || row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="生成时间"
            width="150"
          >
            <template #default="{ row }">
              {{ formatTime(row.createdAt) }}
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="190"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                link
                type="primary"
                @click="handleOpenBatch(row)"
              >
                查看明细
              </el-button>
              <el-button
                link
                type="success"
                @click="handleExportBatch(row)"
              >
                导出 CSV
              </el-button>
            </template>
          </el-table-column>
          <template #empty>
            <div class="empty">
              还没有生成打款批次
            </div>
          </template>
        </el-table>

        <div
          v-if="batchTotal > 0"
          class="pagination"
        >
          <el-pagination
            v-model:current-page="batchPage"
            :page-size="pageSize"
            :total="batchTotal"
            layout="total, prev, pager, next"
            @current-change="loadBatches"
          />
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-drawer
      v-model="batchDrawerVisible"
      title="批次明细"
      size="720px"
    >
      <template v-if="batchDetail">
        <el-descriptions
          :column="2"
          border
          size="small"
        >
          <el-descriptions-item label="批次号">
            {{ batchDetail.batch.batchNo }}
          </el-descriptions-item>
          <el-descriptions-item label="结算日期">
            {{ batchDetail.batch.settleDate }}
          </el-descriptions-item>
          <el-descriptions-item label="人数">
            {{ batchDetail.batch.userCount }}
          </el-descriptions-item>
          <el-descriptions-item label="金额">
            ¥{{ batchDetail.batch.totalYuan }}
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            {{ BATCH_STATUS_LABELS[batchDetail.batch.status] || batchDetail.batch.status }}
          </el-descriptions-item>
          <el-descriptions-item label="生成时间">
            {{ formatTime(batchDetail.batch.createdAt) }}
          </el-descriptions-item>
        </el-descriptions>

        <el-table
          :data="batchDetail.items"
          row-key="id"
          class="batch-items"
          max-height="420"
        >
          <el-table-column
            prop="userId"
            label="用户ID"
            width="120"
          />
          <el-table-column
            label="收款人"
            min-width="150"
          >
            <template #default="{ row }">
              <div>{{ row.name || '—' }}</div>
              <div class="muted">
                {{ row.phone || '—' }}
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="金额"
            width="100"
          >
            <template #default="{ row }">
              ¥{{ row.amountYuan }}
            </template>
          </el-table-column>
          <el-table-column
            label="账户"
            min-width="170"
          >
            <template #default="{ row }">
              <div>{{ row.payMethod }}</div>
              <div class="muted">
                {{ row.accountName }} · {{ row.accountNoMasked }}
              </div>
              <el-button
                link
                type="primary"
                size="small"
                @click="handleRevealAccount(row)"
              >
                查看账号
              </el-button>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="90"
          >
            <template #default="{ row }">
              {{ WITHDRAW_STATUS_LABELS[row.status] || row.status }}
            </template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <el-button @click="batchDrawerVisible = false">
          关闭
        </el-button>
        <el-button
          type="primary"
          :disabled="!batchDetail"
          @click="handleExportCurrentBatch"
        >
          导出 CSV
        </el-button>
      </template>
    </el-drawer>

    <el-dialog
      v-model="accountRevealVisible"
      title="收款账号（敏感）"
      width="480px"
      @closed="accountRevealData = null"
    >
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="本次查看已写入操作日志，请仅用于本笔支付宝打款。"
        class="notice"
      />
      <el-descriptions
        v-if="accountRevealData"
        :column="1"
        border
        size="small"
        class="account-reveal"
      >
        <el-descriptions-item label="用户 ID">
          {{ accountRevealData.userId }}
        </el-descriptions-item>
        <el-descriptions-item label="提现金额">
          ¥{{ accountRevealData.amountYuan }}
        </el-descriptions-item>
        <el-descriptions-item label="收款方式">
          {{ accountRevealData.payMethod }}
        </el-descriptions-item>
        <el-descriptions-item label="收款人姓名">
          {{ accountRevealData.accountName }}
        </el-descriptions-item>
        <el-descriptions-item label="支付宝账号">
          {{ accountRevealData.accountNo }}
        </el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <el-button
          type="primary"
          @click="accountRevealVisible = false"
        >
          关闭
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { usePullToRefresh } from '@promo/shared/composables/usePullToRefresh'
import { ElMessage, ElMessageBox } from 'element-plus'
import { formatTime } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  approveWithdrawal,
  createBatch,
  fetchBatchDetail,
  fetchBatches,
  fetchSettings,
  fetchWithdrawals,
  markWithdrawalFailed,
  markWithdrawalPaid,
  rejectWithdrawal,
  revealWithdrawalAccount,
  type AdminWithdrawal,
  type WithdrawalAccountReveal,
  type WithdrawBatch,
} from './api'
import {
  BATCH_STATUS_LABELS,
  WITHDRAW_STATUS_LABELS,
  WITHDRAW_STATUS_TAGS,
  exportBatchCsv,
} from './utils'

const STATUS_OPTIONS = [
  { label: '全部状态', value: '' },
  { label: '待审核', value: 'applied' },
  { label: '已审核', value: 'approved' },
  { label: '已打款', value: 'paid' },
  { label: '打款失败', value: 'failed' },
  { label: '已驳回', value: 'canceled' },
]

const activeTab = ref<'applications' | 'batches'>('applications')
const loading = ref(false)
const pageSize = 20

const applications = ref<AdminWithdrawal[]>([])
const applicationTotal = ref(0)
const applicationPage = ref(1)
const status = ref('applied')
const keyword = ref('')

const batches = ref<WithdrawBatch[]>([])
const batchTotal = ref(0)
const batchPage = ref(1)
const batchDate = ref('')
const creatingBatch = ref(false)
const batchDaysText = ref('')

const batchDrawerVisible = ref(false)
const batchDetail = ref<{ batch: WithdrawBatch; items: AdminWithdrawal[] } | null>(null)
const accountRevealVisible = ref(false)
const accountRevealData = ref<WithdrawalAccountReveal | null>(null)

const todayKey = (): string => {
  const now = new Date()
  const p = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

const loadApplications = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchWithdrawals({
      status: status.value || undefined,
      keyword: keyword.value.trim() || undefined,
      page: applicationPage.value,
      pageSize,
    })
    applications.value = result.list
    applicationTotal.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载提现申请失败'))
  } finally {
    loading.value = false
  }
}

const loadBatches = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchBatches({ page: batchPage.value, pageSize })
    batches.value = result.list
    batchTotal.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载提现批次失败'))
  } finally {
    loading.value = false
  }
}

const loadBatchDays = async (): Promise<void> => {
  try {
    const settings = await fetchSettings()
    batchDaysText.value = settings.withdrawBatchDays
      .split(',')
      .map((day) => `${day} 日`)
      .join('、')
  } catch {
    batchDaysText.value = ''
  }
}

const handleFilter = (): void => {
  applicationPage.value = 1
  void loadApplications()
}

const handleRevealAccount = async (row: AdminWithdrawal): Promise<void> => {
  try {
    accountRevealData.value = await revealWithdrawalAccount(row.id)
    accountRevealVisible.value = true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '查看收款账号失败'))
  }
}

const handleApprove = async (row: AdminWithdrawal): Promise<void> => {
  try {
    await ElMessageBox.confirm(
      `确认通过该笔 ¥${row.amountYuan} 提现申请？通过后进入支付宝打款流程。`,
      '审核提现',
      { confirmButtonText: '确认通过', type: 'warning' }
    )
    await approveWithdrawal(row.id)
    ElMessage.success('已审核通过')
    await loadApplications()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '审核失败'))
  }
}

const handleReject = async (row: AdminWithdrawal): Promise<void> => {
  try {
    const { value } = await ElMessageBox.prompt(
      '驳回后冻结金额将退回用户可用余额。请填写驳回原因：',
      '驳回提现',
      {
        inputPlaceholder: '如：支付宝账号或收款人姓名有误',
        inputPattern: /^.{1,500}$/,
        inputErrorMessage: '原因不能为空且不超过 500 字',
        confirmButtonText: '确认驳回',
        confirmButtonClass: 'el-button--danger',
      }
    )
    await rejectWithdrawal(row.id, value.trim())
    ElMessage.success('已驳回，金额已退回')
    await loadApplications()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '驳回失败'))
  }
}

const handlePaid = async (row: AdminWithdrawal): Promise<void> => {
  try {
    const { value } = await ElMessageBox.prompt(
      '请填写支付宝转账凭证地址（截图或流水链接），该凭证会随申请留档：',
      '登记打款',
      {
        inputPlaceholder: 'https://...',
        inputPattern: /^.{1,1000}$/,
        inputErrorMessage: '凭证不能为空且不超过 1000 字符',
        confirmButtonText: '确认已打款',
      }
    )
    await markWithdrawalPaid(row.id, value.trim())
    ElMessage.success('已登记打款')
    await loadApplications()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '登记打款失败'))
  }
}

const handleFailed = async (row: AdminWithdrawal): Promise<void> => {
  try {
    const { value } = await ElMessageBox.prompt(
      '打款失败后冻结金额将退回用户可用余额。请填写失败原因：',
      '打款失败',
      {
        inputPlaceholder: '如：支付宝账号不存在',
        inputPattern: /^.{1,500}$/,
        inputErrorMessage: '原因不能为空且不超过 500 字',
        confirmButtonText: '确认失败',
        confirmButtonClass: 'el-button--danger',
      }
    )
    await markWithdrawalFailed(row.id, value.trim())
    ElMessage.success('已标记失败，金额已退回')
    await loadApplications()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '标记失败失败'))
  }
}

const handleCreateBatch = async (): Promise<void> => {
  const settleDate = batchDate.value || todayKey()
  try {
    await ElMessageBox.confirm(
      `按结算日期 ${settleDate} 归集所有已审核且未入批次的提现申请，确认生成？`,
      '生成提现批次',
      { confirmButtonText: '确认生成', type: 'warning' }
    )
    creatingBatch.value = true
    const result = await createBatch(settleDate)
    if (result.batch) {
      ElMessage.success(
        result.created
          ? `批次已生成，归集 ${result.attached} 笔`
          : `批次已存在，本次补挂 ${result.attached} 笔`
      )
    } else {
      ElMessage.warning('暂无可归集的提现申请')
    }
    batchPage.value = 1
    await loadBatches()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getErrorMessage(error, '生成批次失败'))
  } finally {
    creatingBatch.value = false
  }
}

const handleOpenBatch = async (row: WithdrawBatch): Promise<void> => {
  try {
    batchDetail.value = await fetchBatchDetail(row.id)
    batchDrawerVisible.value = true
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载批次明细失败'))
  }
}

const handleExportBatch = async (row: WithdrawBatch): Promise<void> => {
  try {
    const detail = await fetchBatchDetail(row.id)
    exportBatchCsv(detail.batch, detail.items)
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '导出批次失败'))
  }
}

const handleExportCurrentBatch = (): void => {
  if (!batchDetail.value) return
  exportBatchCsv(batchDetail.value.batch, batchDetail.value.items)
}

// 移动端下拉刷新：与页头刷新按钮同一口径，按当前页签刷新（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(
  () => (activeTab.value === 'applications' ? loadApplications() : loadBatches()),
  pageRef,
)

onMounted(() => {
  batchDate.value = todayKey()
  void loadApplications()
  void loadBatches()
  void loadBatchDays()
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

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.status-select {
  width: 140px;
}

.keyword-input {
  width: 260px;
}

.notice {
  margin-bottom: 12px;
}

.account-reveal {
  margin-top: 12px;
}

.date-picker {
  width: 150px;
}

.amount {
  color: var(--el-color-danger);
  font-weight: 600;
}

.muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.danger-text {
  color: var(--el-color-danger);
  font-size: 12px;
}

.empty {
  padding: 24px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.batch-items {
  margin-top: 12px;
}

.mobile-list {
  display: none;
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

  .status-select {
    width: 120px;
  }

  .keyword-input {
    flex: 1 1 160px;
    width: auto;
  }

  .date-picker {
    width: 150px;
  }

  .mobile-list {
    display: block;
  }

  .withdraw-card {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .withdraw-card + .withdraw-card {
    margin-top: 10px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }

  .card-line {
    margin-top: 4px;
    color: var(--el-text-color-primary);
    font-size: 13px;
    line-height: 20px;
    word-break: break-all;
  }

  .card-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 10px;
  }
}
</style>