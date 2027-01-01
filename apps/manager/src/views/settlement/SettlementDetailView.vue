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
            <p>{{ batch.managerNameSnapshot || '-' }} · 创建于 {{ formatDate(batch.createdAt, 'YYYY-MM-DD HH:mm') || '-' }}</p>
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
            v-if="batch.canCancel"
            type="danger"
            plain
            :loading="cancelling"
            @click="handleCancel"
          >
            撤销批次
          </el-button>
          <el-button
            v-if="canManageFunding"
            type="primary"
            @click="fundingVisible = true"
          >
            登记付款
          </el-button>
        </div>
      </div>

      <el-alert
        v-if="isLegacyBatch"
        type="info"
        :closable="false"
        show-icon
        title="历史团队结算批次，经理端仅支持查看；如需继续处理请联系平台。"
      />
      <el-alert
        v-else-if="batch.status === 'funded_pending_review'"
        type="info"
        :closable="false"
        show-icon
        title="已登记付款，等待平台复核确认收款。"
      />
      <el-alert
        v-else-if="batch.status === 'pending_funding' && batch.fundingReviewRemark"
        type="warning"
        :closable="false"
        show-icon
        :title="`上次复核被驳回：${batch.fundingReviewRemark}`"
      />
      <el-alert
        v-else-if="batch.status === 'no_payment'"
        type="info"
        :closable="false"
        show-icon
        title="本批次全部为 0 元明细，无需向平台付款。"
      />
      <el-alert
        v-else-if="batch.status === 'canceled'"
        type="info"
        :closable="false"
        show-icon
        :title="`批次已取消${isManagerOnly ? '，订单已释放' : '，订单已释放回「已通过」'}${batch.cancelReason ? `；原因：${batch.cancelReason}` : ''}`"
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
          <div
            v-if="!isManagerOnly"
            class="summary-item"
          >
            <span class="summary-label">已打款</span>
            <strong class="summary-value">{{ batch.paidItemCount }}</strong>
          </div>
          <div
            v-if="!isManagerOnly"
            class="summary-item"
          >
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
            <strong>{{ formatDate(batch.fundingRegisteredAt, 'YYYY-MM-DD HH:mm') || '—' }}</strong>
          </p>
          <p>
            <span>平台复核时间</span>
            <strong>{{ formatDate(batch.fundingConfirmedAt, 'YYYY-MM-DD HH:mm') || '—' }}</strong>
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
          v-if="canManageFunding && canUploadVoucher(batch.status)"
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
            {{ isManagerOnly ? '明细仅用于对账，驳回单按 0 元计入' : '历史批次明细，仅支持查看' }}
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
                  订单：{{ item.orderId }}
                </p>
                <p
                  v-if="!isManagerOnly && (item.paidAt || item.confirmedAt)"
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
              v-if="!isManagerOnly && item.paidAmountCents > 0 && item.status !== 'confirmed'"
              class="item-progress"
            >
              已付 {{ formatCentsWithSymbol(item.paidAmountCents) }} · 剩余 {{ formatCentsWithSymbol(remainingCents(item)) }}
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
            label="用户姓名"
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
            label="应付"
            width="110"
            align="right"
          >
            <template #default="{ row }">
              <span class="amount">{{ formatCents(row.payableAmountCents) }}</span>
            </template>
          </el-table-column>
          <el-table-column
            v-if="!isManagerOnly"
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
            v-if="!isManagerOnly"
            label="打款时间"
            width="170"
            align="center"
          >
            <template #default="{ row }">
              {{ formatDate(row.paidAt, 'YYYY-MM-DD HH:mm') || '—' }}
            </template>
          </el-table-column>
        </el-table>
      </section>

      <!-- 移动端底部操作区：挂在布局层，随骨架排在 Tabbar 之上 -->
      <MobileActionBar
        v-if="showMobileBar"
        stretch
      >
        <el-button
          :loading="exporting"
          @click="handleExport"
        >
          导出对账单
        </el-button>
        <el-button
          v-if="batch.canCancel"
          type="danger"
          plain
          :loading="cancelling"
          @click="handleCancel"
        >
          撤销批次
        </el-button>
        <el-button
          v-if="canManageFunding"
          type="primary"
          @click="fundingVisible = true"
        >
          登记付款
        </el-button>
      </MobileActionBar>
    </template>

    <FundingDialog
      v-if="detail"
      v-model="fundingVisible"
      :batch="batch"
      mobile
      :texts="fundingTexts"
      @success="fetchDetail"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft } from '@element-plus/icons-vue'
import { formatCents, formatCentsWithSymbol, formatDate } from '@promo/shared/utils/helpers'
import type {
  SettlementBatch,
  SettlementBatchDetail,
  SettlementItem,
} from '@promo/shared/types'
import VoucherField from '@promo/shared/components/settlement/VoucherField.vue'
import VoucherList from '@promo/shared/components/settlement/VoucherList.vue'
import FundingDialog from '@promo/shared/components/settlement/FundingDialog.vue'
import MobileActionBar from '@/components/MobileActionBar.vue'
import { cancelBatch, exportBatchCsv, fetchBatchDetail, saveBlob } from './api'
import {
  batchStatusTag,
  batchStatusText,
  canRegisterFunding,
  canUploadVoucher,
  itemStatusTag,
  itemStatusText,
  maskPhoneText,
  remainingCents,
  showSettlementError,
} from './utils'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'

const route = useRoute()
const router = useRouter()
const { isMobile } = useIsMobile()

/**
 * 登记付款弹窗与平台端共用同一组件，经理端只覆盖差异措辞
 * （缺省文案是管理端「可代录」口径）。
 */
const fundingTexts = {
  title: '登记付款（经理 → 平台）',
  alert: '登记后需平台复核确认收款，复核通过后才能向推广者登记打款。',
  amountHint: (itemCount: number) =>
    `付款金额需与应付总额一致（${itemCount} 笔明细），金额由系统快照计算，不可修改。`,
  voucherLabel: '付款凭证',
  voucherUploadLabel: '上传凭证',
  voucherNoPlaceholder: '选填，便于平台核对',
  successMessage: '付款登记成功，待平台复核',
}

const batchId = String(route.params.id || '')
const detail = ref<SettlementBatchDetail | null>(null)
const loading = ref(false)
const loadError = ref('')
const exporting = ref(false)
const cancelling = ref(false)
const uploadedVoucherId = ref('')
const fundingVisible = ref(false)

const batch = computed<SettlementBatch>(() => detail.value?.batch as SettlementBatch)
const items = computed<SettlementItem[]>(() => detail.value?.items || [])
const vouchers = computed(() => detail.value?.vouchers || [])
const showMobileBar = computed(() => isMobile.value && !!detail.value)
// 新批次只做经理 → 平台交款；历史批次经理端只读
const isManagerOnly = computed(() => batch.value?.settleMode === 'manager_only')
const isLegacyBatch = computed(() => batch.value?.settleMode === 'legacy_team_payout')
const canManageFunding = computed(
  () => isManagerOnly.value && canRegisterFunding(batch.value?.status || '')
)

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

/** 撤销批次：必须填写原因；经理登记付款或平台复核通过后由后端拒绝 */
const handleCancel = async () => {
  if (cancelling.value) return
  try {
    const { value } = await ElMessageBox.prompt(
      '撤销后本批次占用的订单会释放，可重新加入其他批次；已有团队结算（预付/尾款）引用的订单不允许撤销。',
      '撤销批次',
      {
        type: 'warning',
        confirmButtonText: '确认撤销',
        cancelButtonText: '再想想',
        inputPlaceholder: '请填写撤销原因',
        inputValidator: (input: string) =>
          input && input.trim().length >= 2 ? true : '请填写至少 2 个字的撤销原因',
      }
    )
    cancelling.value = true
    await cancelBatch(batchId, String(value || '').trim())
    ElMessage.success('批次已撤销，订单已释放')
    await fetchDetail()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    showSettlementError(error, '撤销批次失败')
  } finally {
    cancelling.value = false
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

/* 移动端底部操作区由 MobileActionBar 渲染到布局层，这里只保留内容区留白 */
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
