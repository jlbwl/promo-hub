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
          <div
            v-if="!isManagerOnly"
            class="summary-item"
          >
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

      <section
        v-if="canPreviewTeamTail"
        class="detail-card"
      >
        <div class="section-head">
          <h4>团队尾款预览</h4>
          <div class="section-actions">
            <span class="section-tip">只读计算，不生成结算单；实时取自批次成员与佣金流水</span>
            <el-button
              size="small"
              :loading="teamPreviewLoading"
              @click="loadTeamPreview"
            >
              刷新
            </el-button>
            <el-button
              size="small"
              :loading="exportingTeamPreview"
              :disabled="!teamPreview"
              @click="handleExportTeamPreview"
            >
              导出团队明细
            </el-button>
          </div>
        </div>

        <el-alert
          v-if="teamPreviewError"
          type="warning"
          :closable="false"
          show-icon
          :title="teamPreviewError"
        />

        <template v-else-if="teamPreview">
          <div class="summary-grid preview-summary">
            <div class="summary-item">
              <span class="summary-label">团队数</span>
              <strong class="summary-value">{{ teamPreview.totals.teamCount }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">合格单尾款合计</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.qualifiedTailCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">驳回单扣减合计</span>
              <strong class="summary-value">{{ formatCents(teamPreview.totals.rejectedDeductionCents) }}</strong>
            </div>
            <div class="summary-item">
              <span class="summary-label">净额合计</span>
              <strong
                class="summary-value"
                :class="{ 'net-negative': teamPreview.totals.netAmountCents < 0 }"
              >
                {{ formatCents(teamPreview.totals.netAmountCents) }}
              </strong>
            </div>
          </div>

          <el-table
            :data="teamPreview.teams"
            border
            stripe
            style="width: 100%;"
          >
            <el-table-column type="expand">
              <template #default="{ row }">
                <div class="preview-expand">
                  <el-table
                    :data="ordersByTeam(row.teamKey)"
                    size="small"
                    border
                  >
                    <el-table-column
                      prop="orderId"
                      label="订单号"
                      min-width="150"
                      show-overflow-tooltip
                    />
                    <el-table-column
                      prop="productName"
                      label="商品"
                      min-width="140"
                      show-overflow-tooltip
                    />
                    <el-table-column
                      label="类型"
                      width="80"
                      align="center"
                    >
                      <template #default="{ row: order }">
                        <el-tag
                          size="small"
                          :type="orderKindTag(order.kind)"
                        >
                          {{ orderKindText(order.kind) }}
                        </el-tag>
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="尾款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.snapshotTailCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已付尾款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.paidTailDeductionCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已付预付"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.paidPrepayCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="已退款"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.refundedCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="抵扣回收"
                      width="95"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.offsetRecoveredCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="扣减"
                      width="90"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        {{ formatCents(order.deductionCents) }}
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="净额"
                      width="95"
                      align="right"
                    >
                      <template #default="{ row: order }">
                        <span :class="{ 'net-negative': order.netCents < 0 }">
                          {{ formatCents(order.netCents) }}
                        </span>
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="备注"
                      min-width="130"
                      show-overflow-tooltip
                    >
                      <template #default="{ row: order }">
                        {{ order.exceptionLabels.length ? order.exceptionLabels.join('、') : '—' }}
                      </template>
                    </el-table-column>
                  </el-table>
                </div>
              </template>
            </el-table-column>
            <el-table-column
              prop="teamName"
              label="团队"
              min-width="120"
              show-overflow-tooltip
            />
            <el-table-column
              prop="orderCount"
              label="订单"
              width="70"
              align="right"
            />
            <el-table-column
              label="合格单"
              width="80"
              align="right"
            >
              <template #default="{ row }">
                {{ row.qualifiedCount }} / {{ formatCents(row.qualifiedTailCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="已付尾款扣减"
              width="120"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.paidTailDeductionCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="驳回单"
              width="80"
              align="right"
            >
              <template #default="{ row }">
                {{ row.rejectedCount }} / {{ formatCents(row.rejectedPaidPrepayCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="已退款"
              width="95"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.refundedCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="抵扣回收"
              width="100"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.offsetRecoveredCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="驳回扣减"
              width="100"
              align="right"
            >
              <template #default="{ row }">
                {{ formatCents(row.rejectedDeductionCents) }}
              </template>
            </el-table-column>
            <el-table-column
              label="未到期 / 异常"
              width="115"
              align="center"
            >
              <template #default="{ row }">
                {{ row.pendingCount }} / {{ row.exceptionCount }}
              </template>
            </el-table-column>
            <el-table-column
              label="净额"
              width="120"
              align="right"
              fixed="right"
            >
              <template #default="{ row }">
                <div class="net-cell">
                  <span :class="{ 'net-negative': row.netAmountCents < 0 }">
                    {{ formatCents(row.netAmountCents) }}
                  </span>
                  <el-tag
                    v-if="row.settlementDirection === 'carryover'"
                    size="small"
                    type="danger"
                  >
                    挂账结转
                  </el-tag>
                </div>
              </template>
            </el-table-column>
          </el-table>
          <p class="preview-note">
            净额为负时不截断，按「挂账结转」显示；未到期订单的尾款不计入净额，需订单完成后重新预览。
          </p>
        </template>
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
          <span class="section-tip">
            {{ isManagerOnly ? '经理 → 平台交款；驳回单按 0 元计入' : '打款 → 到账确认；支持部分打款' }}
          </span>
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
            v-if="!isManagerOnly"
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
  TeamTailPreviewKind,
  TeamTailPreviewOrder,
  TeamTailPreviewResult,
} from '@promo/shared/types'
import VoucherField from './components/VoucherField.vue'
import VoucherList from './components/VoucherList.vue'
import FundingDialog from './components/FundingDialog.vue'
import PayItemDialog from './components/PayItemDialog.vue'
import {
  confirmItem,
  exportBatchCsv,
  exportTeamTailPreviewCsv,
  fetchBatchDetail,
  fetchTeamTailPreview,
  reviewFunding,
  saveBlob,
} from './api'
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
  resolveSettlementError,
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

const teamPreview = ref<TeamTailPreviewResult | null>(null)
const teamPreviewLoading = ref(false)
const teamPreviewError = ref('')
const exportingTeamPreview = ref(false)

const batch = computed<SettlementBatch>(() => detail.value?.batch as SettlementBatch)
const items = computed<SettlementItem[]>(() => detail.value?.items || [])
const vouchers = computed(() => detail.value?.vouchers || [])
const isManagerOnly = computed(() => batch.value?.settleMode === 'manager_only')
/** 仅复核通过（completed）的经理结算批次可预览团队尾款 */
const canPreviewTeamTail = computed(
  () => batch.value?.status === 'completed' && batch.value?.settleMode === 'manager_only'
)

const fetchDetail = async () => {
  loading.value = true
  try {
    detail.value = await fetchBatchDetail(batchId)
    loadError.value = ''
    if (canPreviewTeamTail.value) void loadTeamPreview()
  } catch (error) {
    loadError.value = showSettlementError(error, '获取批次详情失败')
  } finally {
    loading.value = false
  }
}

/** 只读预览：纯查询，不落库、不生成结算单 */
const loadTeamPreview = async () => {
  if (teamPreviewLoading.value || !canPreviewTeamTail.value) return
  teamPreviewLoading.value = true
  teamPreviewError.value = ''
  try {
    teamPreview.value = await fetchTeamTailPreview(batchId)
  } catch (error) {
    teamPreview.value = null
    teamPreviewError.value = resolveSettlementError(error, '获取团队尾款预览失败')
  } finally {
    teamPreviewLoading.value = false
  }
}

const ordersByTeam = (teamKey: string): TeamTailPreviewOrder[] =>
  (teamPreview.value?.orders || []).filter((order) => order.teamKey === teamKey)

const ORDER_KIND_TEXT: Record<TeamTailPreviewKind, string> = {
  qualified: '合格',
  rejected: '驳回',
  pending: '未到期',
  exception: '异常',
}
const ORDER_KIND_TAG: Record<TeamTailPreviewKind, 'success' | 'danger' | 'warning' | 'info'> = {
  qualified: 'success',
  rejected: 'danger',
  pending: 'warning',
  exception: 'info',
}
const orderKindText = (kind: TeamTailPreviewKind): string => ORDER_KIND_TEXT[kind] || kind
const orderKindTag = (kind: TeamTailPreviewKind) => ORDER_KIND_TAG[kind] || 'info'

const handleExportTeamPreview = async () => {
  if (exportingTeamPreview.value) return
  exportingTeamPreview.value = true
  try {
    const blob = await exportTeamTailPreviewCsv(batchId)
    saveBlob(blob, `${batch.value.batchNo || '结算批次'}_团队尾款预览.csv`)
  } catch (error) {
    showSettlementError(error, '导出团队尾款预览失败')
  } finally {
    exportingTeamPreview.value = false
  }
}

const goBack = () => {
  router.push('/settlements')
}

const canPay = (item: SettlementItem): boolean =>
  !isManagerOnly.value &&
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
        isManagerOnly.value
          ? `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次完成。`
          : `确认已收到 ${batch.value.managerNameSnapshot || '该经理'} 的款项 ${formatCentsWithSymbol(batch.value.totalPayableCents)}？确认后批次进入「已收款」，可登记打款。`,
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

.section-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.preview-summary {
  margin-bottom: 12px;
}

.net-negative {
  color: #f56c6c;
}

.net-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.preview-expand {
  padding: 8px 12px;
  background: #fafafa;
}

.preview-note {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}
</style>
