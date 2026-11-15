<template>
  <div class="settlement-admin-detail">
    <div
      v-if="loading && !detail"
      v-loading="true"
      class="detail-loading"
    />

    <el-result
      v-else-if="loadError && !detail"
      icon="warning"
      :title="loadError"
    >
      <template #extra>
        <el-button
          type="primary"
          @click="fetchDetail"
        >
          重新加载
        </el-button>
      </template>
    </el-result>

    <template v-else-if="detail">
      <div class="detail-header">
        <div class="detail-title">
          <el-button
            text
            @click="goBack"
          >
            <el-icon><ArrowLeft /></el-icon>
            返回
          </el-button>
          <div>
            <h3>{{ batch.batchNo }}</h3>
            <p>{{ batch.managerNameSnapshot || '-' }} · 创建于 {{ batch.createdAt || '-' }}</p>
          </div>
          <el-tag :type="batchStatusTag(batch.status)">
            {{ batchStatusText(batch.status) }}
          </el-tag>
        </div>
        <div class="detail-actions">
          <el-button
            :loading="exporting"
            @click="handleExport"
          >
            导出对账单
          </el-button>
          <el-button
            v-if="canRegisterFunding(batch.status)"
            @click="fundingVisible = true"
          >
            代录付款
          </el-button>
          <template v-if="batch.status === 'funded_pending_review'">
            <el-button
              type="danger"
              plain
              @click="handleReview('reject')"
            >
              驳回付款
            </el-button>
            <el-button
              type="success"
              @click="handleReview('approve')"
            >
              复核通过
            </el-button>
          </template>
          <el-tooltip
            :disabled="!cancelBlocked"
            :content="cancelBlocked || '取消批次将释放全部订单'"
            placement="top"
          >
            <span>
              <el-button
                type="danger"
                :disabled="!!cancelBlocked"
                @click="handleCancel"
              >
                取消批次
              </el-button>
            </span>
          </el-tooltip>
        </div>
      </div>

      <el-alert
        v-if="batch.status === 'funded_pending_review'"
        type="warning"
        :closable="false"
        show-icon
        title="经理已登记付款，请核对到账金额与凭证后复核；驳回需填写原因。"
      />
      <el-alert
        v-else-if="batch.status === 'pending_funding' && batch.fundingReviewRemark"
        type="warning"
        :closable="false"
        show-icon
        :title="`上次复核被驳回：${batch.fundingReviewRemark}`"
      />
      <el-alert
        v-else-if="batch.status === 'canceled'"
        type="info"
        :closable="false"
        show-icon
        :title="`批次已取消${batch.cancelReason ? `；原因：${batch.cancelReason}` : ''}`"
      />

      <section class="detail-card">
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">应付总额</span>
            <strong class="summary-value">{{ formatCentsWithSymbol(batch.totalPayableCents) }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">到账金额</span>
            <strong class="summary-value">
              {{ batch.fundingAmountCents === null ? '—' : formatCentsWithSymbol(batch.fundingAmountCents) }}
            </strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">明细数</span>
            <strong class="summary-value">{{ batch.itemCount }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">已打款 / 已到账</span>
            <strong class="summary-value">{{ batch.paidItemCount }} / {{ batch.confirmedItemCount }}</strong>
          </div>
        </div>

        <div class="summary-lines">
          <p>
            <span>付款账户</span><strong>{{ batch.fundingAccount || '—' }}</strong>
          </p>
          <p>
            <span>付款流水号</span><strong>{{ batch.fundingVoucherNo || '—' }}</strong>
          </p>
          <p>
            <span>付款登记时间</span><strong>{{ batch.fundingRegisteredAt || '—' }}</strong>
          </p>
          <p>
            <span>复核时间</span><strong>{{ batch.fundingConfirmedAt || '—' }}</strong>
          </p>
          <p>
            <span>复核备注</span><strong>{{ batch.fundingReviewRemark || '—' }}</strong>
          </p>
          <p>
            <span>完成时间</span><strong>{{ batch.completedAt || '—' }}</strong>
          </p>
        </div>
      </section>

      <section class="detail-card">
        <div class="section-head">
          <h4>付款凭证</h4>
          <span class="section-tip">私有存储，仅鉴权下载</span>
        </div>
        <VoucherList :vouchers="vouchers" />
        <div
          v-if="canUploadVoucher(batch.status)"
          class="voucher-upload"
        >
          <VoucherField
            v-model="uploadedVoucherId"
            :batch-id="batch.id"
            scope="batch_funding"
            upload-label="代传凭证"
            @update:model-value="handleVoucherUploaded"
          />
        </div>
      </section>

      <section class="detail-card">
        <div class="section-head">
          <h4>明细（{{ items.length }} 笔）</h4>
          <span class="section-tip">打款 → 到账确认；支持部分打款</span>
        </div>

        <el-table
          :data="items"
          border
          stripe
          style="width: 100%;"
        >
          <el-table-column
            prop="productNameSnapshot"
            label="产品"
            min-width="170"
            show-overflow-tooltip
          />
          <el-table-column
            prop="payeeNameSnapshot"
            label="收款人"
            width="105"
            show-overflow-tooltip
          />
          <el-table-column
            label="手机号"
            width="125"
          >
            <template #default="{ row }">
              {{ maskPhoneText(row.payeePhoneSnapshot) }}
            </template>
          </el-table-column>
          <el-table-column
            prop="payeeAccountSnapshot"
            label="收款账号"
            min-width="140"
            show-overflow-tooltip
          />
          <el-table-column
            label="应付 / 已付 / 剩余"
            width="190"
            align="right"
          >
            <template #default="{ row }">
              <span class="amount">
                {{ formatCents(row.payableAmountCents) }} / {{ formatCents(row.paidAmountCents) }} /
                {{ formatCents(remainingCents(row)) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="95"
            align="center"
          >
            <template #default="{ row }">
              <el-tag
                size="small"
                :type="itemStatusTag(row.status)"
              >
                {{ itemStatusText(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column
            label="打款 / 到账时间"
            width="180"
            align="center"
          >
            <template #default="{ row }">
              <div class="time-cell">
                <span>{{ row.paidAt || '—' }}</span>
                <span>{{ row.confirmedAt || '—' }}</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="170"
            align="center"
            fixed="right"
          >
            <template #default="{ row }">
              <el-button
                v-if="canPay(row)"
                text
                type="primary"
                size="small"
                @click="openPayDialog(row)"
              >
                登记打款
              </el-button>
              <el-button
                v-if="row.status === 'paid'"
                text
                type="success"
                size="small"
                @click="handleConfirmItem(row)"
              >
                确认到账
              </el-button>
              <span
                v-if="!canPay(row) && row.status !== 'paid'"
                class="table-empty"
              >—</span>
            </template>
          </el-table-column>
        </el-table>
      </section>

      <FundingDialog
        v-model="fundingVisible"
        :batch="batch"
        @success="fetchDetail"
      />
      <PayItemDialog
        v-model="payVisible"
        :item="payingItem"
        :batch-id="batchId"
        @success="fetchDetail"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { formatCents, formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
} from '@promo/shared/types'
import VoucherField from './components/VoucherField.vue'
import VoucherList from './components/VoucherList.vue'
import FundingDialog from './components/FundingDialog.vue'
import PayItemDialog from './components/PayItemDialog.vue'
import {
  cancelBatch,
  confirmItem,
  exportBatchCsv,
  fetchBatchDetail,
  reviewFunding,
  saveBlob,
} from './api'
import {
  batchStatusTag,
  batchStatusText,
  canRegisterFunding,
  canRegisterPayout,
  canUploadVoucher,
  cancelBlockedReason,
  itemStatusTag,
  itemStatusText,
  maskPhoneText,
  remainingCents,
  showSettlementError,
} from './utils'

const route = useRoute()
const router = useRouter()

const batchId = String(route.params.id || '')
const detail = ref<SettlementBatchDetail | null>(null)
const loading = ref(false)
const loadError = ref('')
const exporting = ref(false)
const uploadedVoucherId = ref('')
const fundingVisible = ref(false)
const payVisible = ref(false)
const payingItem = ref<SettlementItem | null>(null)

const batch = computed<SettlementBatch>(() => detail.value?.batch as SettlementBatch)
const items = computed<SettlementItem[]>(() => detail.value?.items || [])
const vouchers = computed(() => detail.value?.vouchers || [])
const cancelBlocked = computed(() => (detail.value ? cancelBlockedReason(batch.value) : ''))

const fetchDetail = async () => {
  loading.value = true
  try {
    detail.value = await fetchBatchDetail(batchId)
    loadError.value = ''
  } catch (error) {
    loadError.value = showSettlementError(error, '获取批次详情失败')
  } finally {
    loading.value = false
  }
}

const goBack = () => {
  router.push('/settlements')
}

const canPay = (item: SettlementItem): boolean =>
  ['pending', 'failed'].includes(item.status) &&
  canRegisterPayout(batch.value?.status || '') &&
  remainingCents(item) > 0

const openPayDialog = (item: SettlementItem) => {
  payingItem.value = item
  payVisible.value = true
}

const handleVoucherUploaded = (voucherId: string) => {
  if (!voucherId) return
  fetchDetail()
}

const handleExport = async () => {
  if (exporting.value) return
  exporting.value = true
  try {
    const blob = await exportBatchCsv(batchId)
    saveBlob(blob, `${batch.value.batchNo || '结算批次'}_对账单.csv`)
  } catch (error) {
    showSettlementError(error, '导出对账单失败')
  } finally {
    exporting.value = false
  }
}

/** 复核收款：二次确认；驳回需填写原因 */
const handleReview = async (action: 'approve' | 'reject') => {
  try {
    if (action === 'approve') {
      await ElMessageBox.confirm(
        `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次进入「已收款」，可登记打款。`,
        '复核通过',
        { type: 'warning', confirmButtonText: '确认收款', cancelButtonText: '取消' }
      )
      await reviewFunding(batchId, 'approve', '')
      ElMessage.success('已确认收款')
    } else {
      const { value } = await ElMessageBox.prompt('请填写驳回原因（经理可在批次详情看到）', '驳回付款', {
        type: 'warning',
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputValidator: (input: string) => (input && input.trim().length >= 2 ? true : '请填写至少 2 个字的驳回原因'),
      })
      await reviewFunding(batchId, 'reject', String(value || '').trim())
      ElMessage.success('已驳回，批次退回待付款')
    }
    fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '复核操作失败')
  }
}

/** 确认到账：二次确认后订单转 settled */
const handleConfirmItem = async (item: SettlementItem) => {
  try {
    await ElMessageBox.confirm(
      `确认 ${item.payeeNameSnapshot || '该推广者'} 已收到 ${formatCentsWithSymbol(item.paidAmountCents)}？确认后该笔订单转为「已结算」，不可撤销。`,
      '确认到账',
      { type: 'warning', confirmButtonText: '确认到账', cancelButtonText: '取消' }
    )
    await confirmItem(item.id)
    ElMessage.success('到账确认成功')
    fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '确认到账失败')
  }
}

/** 取消批次：二次确认 + 必填原因；已打款未确认的批次会被服务端拦截 */
const handleCancel = async () => {
  if (cancelBlocked.value) {
    ElMessage.warning(cancelBlocked.value)
    return
  }
  try {
    const { value } = await ElMessageBox.prompt(
      '取消后批次内订单将释放回「已通过」，可重新入批。请填写取消原因：',
      '取消批次',
      {
        type: 'warning',
        confirmButtonText: '确认取消批次',
        cancelButtonText: '返回',
        inputValidator: (input: string) => (input && input.trim().length >= 2 ? true : '请填写至少 2 个字的原因'),
      }
    )
    await cancelBatch(batchId, String(value || '').trim())
    ElMessage.success('批次已取消')
    fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '取消批次失败')
  }
}

onMounted(() => {
  if (!batchId) {
    ElMessage.error('缺少批次 ID')
    router.replace('/settlements')
    return
  }
  fetchDetail()
})
</script>

<style lang="scss" scoped>
.settlement-admin-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px;
}

.detail-loading {
  min-height: 240px;
}

.detail-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.detail-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;

  h3 {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    color: #303133;
  }

  p {
    margin: 2px 0 0;
    font-size: 12px;
    color: #909399;
  }
}

.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-card {
  padding: 14px;
  background: #ffffff;
  border: 1px solid #ebeef5;
  border-radius: 12px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.summary-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.summary-label {
  font-size: 12px;
  color: #909399;
}

.summary-value {
  font-size: 17px;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.summary-lines {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 16px;
  padding-top: 12px;
  margin-top: 12px;
  border-top: 1px dashed #ebeef5;

  p {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin: 0;
    font-size: 13px;
    color: #909399;
  }

  strong {
    max-width: 65%;
    overflow: hidden;
    font-weight: 500;
    color: #303133;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 10px;

  h4 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
    color: #303133;
  }
}

.section-tip {
  font-size: 12px;
  color: #909399;
}

.voucher-upload {
  padding-top: 10px;
  margin-top: 10px;
  border-top: 1px dashed #ebeef5;
}

.amount {
  font-variant-numeric: tabular-nums;
}

.time-cell {
  display: flex;
  flex-direction: column;
  font-size: 12px;
  line-height: 1.5;
  color: #606266;
}

.table-empty {
  color: #c0c4cc;
}
</style>
