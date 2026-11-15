<template>
  <div
    class="settlement-detail"
    :class="{ 'has-mobile-bar': showMobileBar }"
  >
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
      <!-- 头部：批次号 / 状态 / 操作 -->
      <div class="detail-header">
        <div class="detail-title">
          <button
            v-if="isMobile"
            type="button"
            class="back-btn"
            aria-label="返回批次列表"
            @click="goBack"
          >
            <el-icon><ArrowLeft /></el-icon>
          </button>
          <div class="title-text">
            <h3>{{ batch.batchNo }}</h3>
            <p>{{ batch.managerNameSnapshot || '-' }} · 创建于 {{ batch.createdAt || '-' }}</p>
          </div>
          <el-tag :type="batchStatusTag(batch.status)">
            {{ batchStatusText(batch.status) }}
          </el-tag>
        </div>
        <div
          v-if="!isMobile"
          class="detail-actions"
        >
          <el-button
            :loading="exporting"
            @click="handleExport"
          >
            导出对账单
          </el-button>
          <el-button
            v-if="canRegisterFunding(batch.status)"
            type="primary"
            @click="fundingVisible = true"
          >
            登记付款
          </el-button>
        </div>
      </div>

      <el-alert
        v-if="batch.status === 'funded_pending_review'"
        type="info"
        :closable="false"
        show-icon
        title="已登记付款，等待平台复核确认收款；确认后方可向推广者登记打款。"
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
        :title="`批次已取消，订单已释放回「已通过」${batch.cancelReason ? `；原因：${batch.cancelReason}` : ''}`"
      />

      <!-- 汇总 -->
      <section class="detail-card">
        <div class="summary-grid">
          <div class="summary-item">
            <span class="summary-label">应付总额</span>
            <strong class="summary-value">{{ formatCentsWithSymbol(batch.totalPayableCents) }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">明细数</span>
            <strong class="summary-value">{{ batch.itemCount }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">已打款</span>
            <strong class="summary-value">{{ batch.paidItemCount }}</strong>
          </div>
          <div class="summary-item">
            <span class="summary-label">已到账</span>
            <strong class="summary-value">{{ batch.confirmedItemCount }}</strong>
          </div>
        </div>

        <div class="summary-lines">
          <p>
            <span>经理付款</span>
            <strong>{{ batch.fundingAmountCents === null ? '—' : formatCentsWithSymbol(batch.fundingAmountCents) }}</strong>
          </p>
          <p>
            <span>付款账户</span>
            <strong>{{ batch.fundingAccount || '—' }}</strong>
          </p>
          <p>
            <span>付款流水号</span>
            <strong>{{ batch.fundingVoucherNo || '—' }}</strong>
          </p>
          <p>
            <span>付款登记时间</span>
            <strong>{{ batch.fundingRegisteredAt || '—' }}</strong>
          </p>
          <p>
            <span>平台复核时间</span>
            <strong>{{ batch.fundingConfirmedAt || '—' }}</strong>
          </p>
        </div>
      </section>

      <!-- 凭证 -->
      <section class="detail-card">
        <div class="section-head">
          <h4>付款凭证</h4>
          <span class="section-tip">
            凭证为私有文件，仅登录后经鉴权下载
          </span>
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
            @update:model-value="handleVoucherUploaded"
          />
        </div>
      </section>

      <!-- 明细 -->
      <section class="detail-card">
        <div class="section-head">
          <h4>明细（{{ items.length }} 笔）</h4>
          <span class="section-tip">
            支持部分打款，累计不超过应付金额
          </span>
        </div>

        <!-- 移动端：卡片 -->
        <div
          v-if="isMobile"
          class="item-cards"
        >
          <article
            v-for="item in items"
            :key="item.id"
            class="item-card"
          >
            <div class="item-main">
              <div class="item-left">
                <h5 class="item-title">
                  {{ item.productNameSnapshot }}
                </h5>
                <p class="item-sub">
                  {{ item.payeeNameSnapshot || '-' }} · {{ maskPhoneText(item.payeePhoneSnapshot) }}
                </p>
                <p class="item-sub">
                  收款账号：{{ item.payeeAccountSnapshot || '-' }}
                </p>
                <p class="item-sub">
                  订单：{{ item.orderId }}
                </p>
                <p
                  v-if="item.paidAt || item.confirmedAt"
                  class="item-sub"
                >
                  {{ item.confirmedAt ? `到账：${item.confirmedAt}` : `打款：${item.paidAt}` }}
                </p>
              </div>
              <div class="item-right">
                <span class="item-amount">{{ formatCentsWithSymbol(item.payableAmountCents) }}</span>
                <el-tag
                  size="small"
                  round
                  :type="itemStatusTag(item.status)"
                >
                  {{ itemStatusText(item.status) }}
                </el-tag>
              </div>
            </div>
            <p
              v-if="item.paidAmountCents > 0 && item.status !== 'confirmed'"
              class="item-progress"
            >
              已付 {{ formatCentsWithSymbol(item.paidAmountCents) }} · 剩余 {{ formatCentsWithSymbol(remainingCents(item)) }}
            </p>
            <BottomActionBar
              v-if="canPay(item)"
            >
              <el-button
                type="primary"
                @click="openPayDialog(item)"
              >
                登记打款
              </el-button>
            </BottomActionBar>
            <p
              v-else-if="item.status === 'pending' && !canRegisterPayout(batch.status)"
              class="item-hint"
            >
              待平台确认收款后可登记打款
            </p>
          </article>
        </div>

        <!-- 桌面端：表格 -->
        <el-table
          v-else
          :data="items"
          border
          stripe
          style="width: 100%;"
        >
          <el-table-column
            prop="productNameSnapshot"
            label="产品"
            min-width="180"
            show-overflow-tooltip
          />
          <el-table-column
            prop="payeeNameSnapshot"
            label="收款人"
            width="110"
            show-overflow-tooltip
          />
          <el-table-column
            label="手机号"
            width="130"
          >
            <template #default="{ row }">
              {{ maskPhoneText(row.payeePhoneSnapshot) }}
            </template>
          </el-table-column>
          <el-table-column
            prop="payeeAccountSnapshot"
            label="收款账号"
            min-width="150"
            show-overflow-tooltip
          />
          <el-table-column
            label="应付"
            width="110"
            align="right"
          >
            <template #default="{ row }">
              <span class="amount">{{ formatCents(row.payableAmountCents) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="已付"
            width="110"
            align="right"
          >
            <template #default="{ row }">
              <span class="amount">{{ formatCents(row.paidAmountCents) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            label="状态"
            width="100"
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
            label="打款时间"
            width="170"
            align="center"
          >
            <template #default="{ row }">
              {{ row.paidAt || '—' }}
            </template>
          </el-table-column>
          <el-table-column
            label="操作"
            width="150"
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
              <el-tooltip
                v-else-if="row.status === 'pending' && !canRegisterPayout(batch.status)"
                content="待平台确认收款后可登记打款"
                placement="top"
              >
                <!-- disabled 按钮不派发 mouseenter，用 span 承载 tooltip 触发 -->
                <span class="payout-tooltip-trigger">
                  <el-button
                    text
                    size="small"
                    disabled
                  >
                    登记打款
                  </el-button>
                </span>
              </el-tooltip>
              <span
                v-else
                class="table-empty"
              >—</span>
            </template>
          </el-table-column>
        </el-table>
      </section>

      <!-- 移动端底部操作区 -->
      <div
        v-if="showMobileBar"
        class="mobile-detail-bar"
      >
        <el-button
          :loading="exporting"
          @click="handleExport"
        >
          导出对账单
        </el-button>
        <el-button
          v-if="canRegisterFunding(batch.status)"
          type="primary"
          @click="fundingVisible = true"
        >
          登记付款
        </el-button>
      </div>
    </template>

    <FundingDialog
      v-if="detail"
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
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { formatCents, formatCentsWithSymbol } from '@promo/shared/utils/helpers'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
} from '@promo/shared/types'
import BottomActionBar from '@/components/BottomActionBar.vue'
import VoucherField from './components/VoucherField.vue'
import VoucherList from './components/VoucherList.vue'
import FundingDialog from './components/FundingDialog.vue'
import PayItemDialog from './components/PayItemDialog.vue'
import { exportBatchCsv, fetchBatchDetail, saveBlob } from './api'
import {
  batchStatusTag,
  batchStatusText,
  canRegisterFunding,
  canRegisterPayout,
  canUploadVoucher,
  itemStatusTag,
  itemStatusText,
  maskPhoneText,
  remainingCents,
  showSettlementError,
} from './utils'
import { useIsMobile } from '@/composables/useIsMobile'

const route = useRoute()
const router = useRouter()
const { isMobile } = useIsMobile()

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
const showMobileBar = computed(() => isMobile.value && !!detail.value)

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

/** 明细是否还能登记打款（部分打款：有剩余即可继续） */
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
  // 上传成功后刷新凭证列表与批次状态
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
.settlement-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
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
    word-break: break-all;
  }

  p {
    margin: 2px 0 0;
    font-size: 12px;
    color: #909399;
  }
}

.title-text {
  min-width: 0;
  flex: 1;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-left: -10px;
  color: #303133;
  cursor: pointer;
  background: none;
  border: 0;
}

.detail-actions {
  display: flex;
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

.table-empty {
  color: #c0c4cc;
}

.item-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.item-card {
  padding: 12px;
  border: 1px solid #ebeef5;
  border-radius: 10px;
}

.item-main {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.item-left {
  flex: 1;
  min-width: 0;
}

.item-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  word-break: break-all;
}

.item-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #909399;
  word-break: break-all;
}

.item-right {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
}

.item-amount {
  font-size: 15px;
  font-weight: 600;
  color: #303133;
  font-variant-numeric: tabular-nums;
}

.item-progress {
  margin: 8px 0 0;
  font-size: 12px;
  color: #e6a23c;
  font-variant-numeric: tabular-nums;
}

.item-hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: #909399;
}

/* 移动端底部操作区：抬到 Tabbar（56px）之上 + 44px */
.mobile-detail-bar {
  position: fixed;
  right: 0;
  bottom: calc(56px + env(safe-area-inset-bottom));
  left: 0;
  z-index: 20;
  display: flex;
  gap: 10px;
  padding: 10px 16px;
  background: #ffffff;
  box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.06);

  :deep(.el-button) {
    flex: 1;
    min-height: 44px;
    margin-left: 0;
  }
}

.has-mobile-bar {
  padding-bottom: 80px;
}

@media (max-width: 768px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .summary-lines {
    grid-template-columns: 1fr;
  }

  .detail-title h3 {
    font-size: 16px;
  }
}
</style>
