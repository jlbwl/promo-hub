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
        <h3>钱包与流水</h3>
        <p>四个余额分列展示；流水区分拉新奖励、订单分成与冲正，人工调账只影响可用余额并强制留痕。</p>
      </div>
      <el-button
        class="desktop-only"
        :loading="loading"
        @click="activeTab === 'wallets' ? loadWallets() : loadRecords()"
      >
        刷新
      </el-button>
    </div>

    <el-tabs v-model="activeTab">
      <el-tab-pane
        label="钱包账户"
        name="wallets"
      >
        <div class="filter-bar">
          <el-input
            v-model="walletKeyword"
            class="keyword-input"
            placeholder="用户ID / 姓名 / 手机号"
            clearable
            @keyup.enter="handleWalletFilter"
            @clear="handleWalletFilter"
          />
          <el-button
            type="primary"
            @click="handleWalletFilter"
          >
            搜索
          </el-button>
        </div>

        <el-table
          v-loading="loading"
          :data="wallets"
          row-key="userId"
          class="desktop-only"
        >
          <el-table-column
            label="用户"
            min-width="170"
          >
            <template #default="{ row }">
              <div>{{ row.name || '—' }}</div>
              <div class="muted">
                {{ row.phone || '—' }} · {{ row.userId }}
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="可提现"
            width="110"
          >
            <template #default="{ row }">
              <span class="amount">¥{{ row.availableYuan }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="待结算"
            width="100"
          >
            <template #default="{ row }">
              ¥{{ row.pendingYuan }}
            </template>
          </el-table-column>
          <el-table-column
            label="冻结"
            width="100"
          >
            <template #default="{ row }">
              ¥{{ row.frozenYuan }}
            </template>
          </el-table-column>
          <el-table-column
            label="已提现"
            width="100"
          >
            <template #default="{ row }">
              ¥{{ row.withdrawnYuan }}
            </template>
          </el-table-column>
          <el-table-column
            label="更新时间"
            width="150"
          >
            <template #default="{ row }">
              {{ formatTime(row.updatedAt || '') }}
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="90"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                link
                type="primary"
                @click="openAdjust(row)"
              >
                调账
              </el-button>
            </template>
          </el-table-column>
          <template #empty>
            <div class="empty">
              没有符合条件的钱包账户
            </div>
          </template>
        </el-table>

        <div
          v-loading="loading"
          class="mobile-list"
        >
          <article
            v-for="row in wallets"
            :key="row.userId"
            class="wallet-card"
          >
            <div class="card-head">
              <span class="card-title">{{ row.name || row.userId }}</span>
              <span class="amount">¥{{ row.availableYuan }}</span>
            </div>
            <div class="card-line muted">
              {{ row.phone || '—' }} · {{ row.userId }}
            </div>
            <div class="balance-grid">
              <span>待结算 ¥{{ row.pendingYuan }}</span>
              <span>冻结 ¥{{ row.frozenYuan }}</span>
              <span>已提现 ¥{{ row.withdrawnYuan }}</span>
            </div>
            <div class="card-actions">
              <el-button
                size="small"
                type="primary"
                @click="openAdjust(row)"
              >
                调账
              </el-button>
            </div>
          </article>
          <div
            v-if="!loading && wallets.length === 0"
            class="empty"
          >
            没有符合条件的钱包账户
          </div>
        </div>

        <div
          v-if="walletTotal > 0"
          class="pagination"
        >
          <el-pagination
            v-model:current-page="walletPage"
            :page-size="pageSize"
            :total="walletTotal"
            layout="total, prev, pager, next"
            @current-change="loadWallets"
          />
        </div>
      </el-tab-pane>

      <el-tab-pane
        label="流水明细"
        name="records"
      >
        <div class="filter-bar">
          <el-input
            v-model="recordKeyword"
            class="keyword-input"
            placeholder="用户ID / 姓名 / 手机号"
            clearable
            @keyup.enter="handleRecordFilter"
            @clear="handleRecordFilter"
          />
          <el-select
            v-model="recordType"
            placeholder="全部类型"
            clearable
            class="type-select"
            @change="handleRecordFilter"
          >
            <el-option
              v-for="(label, value) in WALLET_RECORD_TYPE_LABELS"
              :key="value"
              :label="label"
              :value="value"
            />
          </el-select>
          <el-select
            v-model="recordStatus"
            placeholder="全部状态"
            clearable
            class="type-select"
            @change="handleRecordFilter"
          >
            <el-option
              v-for="(label, value) in WALLET_RECORD_STATUS_LABELS"
              :key="value"
              :label="label"
              :value="value"
            />
          </el-select>
          <el-date-picker
            v-model="recordRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            class="range-picker"
          />
          <el-checkbox
            v-model="includeShadow"
            @change="handleRecordFilter"
          >
            含影子
          </el-checkbox>
          <el-button
            type="primary"
            @click="handleRecordFilter"
          >
            搜索
          </el-button>
        </div>

        <el-table
          v-loading="loading"
          :data="records"
          row-key="id"
        >
          <el-table-column
            label="时间"
            width="150"
          >
            <template #default="{ row }">
              {{ formatTime(row.createdAt) }}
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
            label="类型"
            width="110"
          >
            <template #default="{ row }">
              {{ WALLET_RECORD_TYPE_LABELS[row.type] || row.type }}
            </template>
          </el-table-column>
          <el-table-column
            label="金额"
            width="120"
          >
            <template #default="{ row }">
              <span :class="row.direction === 1 ? 'amount' : 'amount-negative'">
                {{ row.direction === 1 ? '+' : '-' }}¥{{ row.amountYuan }}
              </span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="90"
          >
            <template #default="{ row }">
              {{ WALLET_RECORD_STATUS_LABELS[row.status] || row.status }}
            </template>
          </el-table-column>
          <el-table-column
            label="结算日"
            width="110"
          >
            <template #default="{ row }">
              {{ row.settleDate || '—' }}
            </template>
          </el-table-column>
          <el-table-column
            label="关联"
            min-width="170"
          >
            <template #default="{ row }">
              <span class="muted">{{ describeWalletRecordTarget(row) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="备注"
            min-width="140"
          >
            <template #default="{ row }">
              <span class="muted">{{ row.remark || '—' }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="100"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                link
                type="primary"
                @click="openSnapshot(row)"
              >
                查看快照
              </el-button>
            </template>
          </el-table-column>
          <template #empty>
            <div class="empty">
              没有符合条件的钱包流水
            </div>
          </template>
        </el-table>

        <div
          v-if="recordTotal > 0"
          class="pagination"
        >
          <el-pagination
            v-model:current-page="recordPage"
            :page-size="pageSize"
            :total="recordTotal"
            layout="total, prev, pager, next"
            @current-change="loadRecords"
          />
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog
      v-model="adjustVisible"
      title="人工调账"
      width="480px"
    >
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="调账直接变更可用余额，不产生订单佣金变动；正数增加，负数扣减。"
        class="notice"
      />
      <el-form
        label-width="90px"
        label-position="left"
      >
        <el-form-item label="用户 ID">
          <el-input
            :model-value="adjustTarget?.userId || ''"
            disabled
          />
        </el-form-item>
        <el-form-item label="金额（元）">
          <el-input
            v-model="adjustForm.amount"
            placeholder="如 100 或 -50.5"
          />
        </el-form-item>
        <el-form-item label="调账原因">
          <el-input
            v-model="adjustForm.reason"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="必填，将写入流水与操作日志"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="adjustVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="adjusting"
          @click="handleAdjust"
        >
          确认调账
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="snapshotVisible"
      title="流水计算快照"
      width="560px"
    >
      <pre class="snapshot">{{ snapshotText }}</pre>
      <template #footer>
        <el-button
          type="primary"
          @click="snapshotVisible = false"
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
import { ElMessage } from 'element-plus'
import { formatTime } from '@promo/shared/utils/helpers'
import { getErrorMessage } from '@promo/shared/utils/errors'
import {
  adjustWallet,
  fetchWalletRecords,
  fetchWallets,
  type AdminWallet,
  type WalletRecord,
} from './api'
import {
  WALLET_RECORD_STATUS_LABELS,
  WALLET_RECORD_TYPE_LABELS,
  describeWalletRecordTarget,
  parseSignedYuan,
} from './utils'

const activeTab = ref<'wallets' | 'records'>('wallets')
const loading = ref(false)
const pageSize = 20

const wallets = ref<AdminWallet[]>([])
const walletTotal = ref(0)
const walletPage = ref(1)
const walletKeyword = ref('')

const records = ref<WalletRecord[]>([])
const recordTotal = ref(0)
const recordPage = ref(1)
const recordKeyword = ref('')
const recordType = ref('')
const recordStatus = ref('')
const recordRange = ref<[string, string] | null>(null)
const includeShadow = ref(false)

const adjustVisible = ref(false)
const adjusting = ref(false)
const adjustTarget = ref<AdminWallet | null>(null)
const adjustForm = ref({ amount: '', reason: '', idempotencyKey: '' })

const snapshotVisible = ref(false)
const snapshotText = ref('')

const newAdjustKey = (): string =>
  `admin_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`

const loadWallets = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchWallets({
      keyword: walletKeyword.value.trim() || undefined,
      page: walletPage.value,
      pageSize,
    })
    wallets.value = result.list
    walletTotal.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载钱包账户失败'))
  } finally {
    loading.value = false
  }
}

const loadRecords = async (): Promise<void> => {
  loading.value = true
  try {
    const result = await fetchWalletRecords({
      keyword: recordKeyword.value.trim() || undefined,
      type: recordType.value || undefined,
      status: recordStatus.value || undefined,
      startDate: recordRange.value?.[0],
      endDate: recordRange.value?.[1],
      includeShadow: includeShadow.value || undefined,
      page: recordPage.value,
      pageSize,
    })
    records.value = result.list
    recordTotal.value = result.total
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '加载钱包流水失败'))
  } finally {
    loading.value = false
  }
}

const handleWalletFilter = (): void => {
  walletPage.value = 1
  void loadWallets()
}

const handleRecordFilter = (): void => {
  recordPage.value = 1
  void loadRecords()
}

const openAdjust = (row: AdminWallet): void => {
  adjustTarget.value = row
  adjustForm.value = { amount: '', reason: '', idempotencyKey: newAdjustKey() }
  adjustVisible.value = true
}

const handleAdjust = async (): Promise<void> => {
  const target = adjustTarget.value
  if (!target) return
  const amountCents = parseSignedYuan(adjustForm.value.amount)
  if (amountCents === null) {
    ElMessage.warning('金额需为非零数字，最多两位小数')
    return
  }
  const reason = adjustForm.value.reason.trim()
  if (!reason) {
    ElMessage.warning('请填写调账原因')
    return
  }
  adjusting.value = true
  try {
    await adjustWallet(target.userId, {
      amountCents,
      reason,
      idempotencyKey: adjustForm.value.idempotencyKey,
    })
    ElMessage.success('调账完成')
    adjustVisible.value = false
    await loadWallets()
    if (activeTab.value === 'records') await loadRecords()
  } catch (error) {
    ElMessage.error(getErrorMessage(error, '调账失败'))
  } finally {
    adjusting.value = false
  }
}

const openSnapshot = (row: WalletRecord): void => {
  snapshotText.value =
    row.calcSnapshot === null || row.calcSnapshot === undefined
      ? '无快照数据'
      : JSON.stringify(row.calcSnapshot, null, 2)
  snapshotVisible.value = true
}

// 移动端下拉刷新：与页头刷新按钮同一口径，按当前页签刷新（桌面端不注册手势）
const pageRef = ref<HTMLElement | null>(null)
const { offset, hintText } = usePullToRefresh(
  () => (activeTab.value === 'wallets' ? loadWallets() : loadRecords()),
  pageRef,
)

onMounted(() => {
  void loadWallets()
  void loadRecords()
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

.keyword-input {
  width: 240px;
}

.type-select {
  width: 130px;
}

.range-picker {
  width: 260px;
}

.amount {
  color: var(--el-color-danger);
  font-weight: 600;
}

.amount-negative {
  color: var(--el-color-success);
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

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.notice {
  margin-bottom: 12px;
}

.snapshot {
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

  .keyword-input,
  .range-picker {
    width: 100%;
  }

  .mobile-list {
    display: block;
  }

  .wallet-card {
    padding: 12px;
    background: #fff;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: 8px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
  }

  .wallet-card + .wallet-card {
    margin-top: 10px;
  }

  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .card-title {
    color: var(--el-text-color-primary);
    font-size: 14px;
    font-weight: 600;
  }

  .card-line {
    margin-top: 4px;
  }

  .balance-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    margin-top: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }

  .card-actions {
    margin-top: 10px;
    text-align: right;
  }
}
</style>