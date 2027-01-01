<template>
  <div class="receipt-panel">
    <div class="receipt-toolbar">
      <el-select
        v-model="status"
        placeholder="全部状态"
        clearable
        class="receipt-status"
        @change="reload"
      >
        <el-option
          v-for="option in STATUS_OPTIONS"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <!-- 窄屏：双月区间面板固定 646px 会溢出，改为两个单日选择器 -->
      <div
        v-if="isMobile"
        class="receipt-date-fields"
      >
        <el-date-picker
          :model-value="periodRange?.[0] || ''"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="周期开始"
          class="receipt-date-field"
          :editable="false"
          popper-class="mobile-date-popper"
          @update:model-value="(value: string | null) => setPeriod(0, value)"
        />
        <span class="receipt-date-sep">至</span>
        <el-date-picker
          :model-value="periodRange?.[1] || ''"
          type="date"
          value-format="YYYY-MM-DD"
          placeholder="周期结束"
          class="receipt-date-field"
          :editable="false"
          popper-class="mobile-date-popper"
          @update:model-value="(value: string | null) => setPeriod(1, value)"
        />
      </div>
      <el-date-picker
        v-else
        v-model="periodRange"
        type="daterange"
        value-format="YYYY-MM-DD"
        start-placeholder="周期开始"
        end-placeholder="周期结束"
        class="receipt-date"
        @change="reload"
      />
      <el-button
        type="primary"
        plain
        @click="reload"
      >
        查询
      </el-button>
    </div>

    <p class="receipt-tip">
      应缴金额为「当前净应收」：周期内审核通过订单的渠道价合计，减去已发生的退款、冲正与抵扣，
      含周期后发生的冲减，永远反映最新净额。登记付款后需平台确认，确认前不算已到账。
    </p>

    <div
      v-loading="loading"
      class="receipt-cards"
    >
      <el-empty
        v-if="!loading && list.length === 0"
        description="暂无应缴记录"
      />
      <article
        v-for="receipt in list"
        :key="receipt.id"
        class="receipt-card"
      >
        <header class="receipt-card-head">
          <span class="receipt-no">{{ receipt.receiptNo }}</span>
          <el-tag
            size="small"
            :type="statusTag(receipt.status)"
          >
            {{ receipt.statusText }}
          </el-tag>
        </header>
        <p class="receipt-period">
          周期：{{ receipt.periodStart }} 至 {{ receipt.periodEnd }} · 审核通过 {{ receipt.orderCount }} 笔
        </p>
        <div class="receipt-stats">
          <div class="receipt-stat">
            <span>应缴</span>
            <strong>{{ formatCents(receipt.dueAmountCents) }}</strong>
          </div>
          <div class="receipt-stat">
            <span>已登记付款</span>
            <strong>{{ receipt.paidAmountCents === null ? '—' : formatCents(receipt.paidAmountCents) }}</strong>
          </div>
        </div>
        <div class="receipt-card-foot">
          <span class="receipt-meta">
            <template v-if="receipt.status === 'confirmed'">
              到账 {{ formatDate(receipt.confirmedAt, 'YYYY-MM-DD HH:mm') || '—' }}
            </template>
            <template v-else-if="receipt.status === 'registered'">
              待平台确认 · 登记于 {{ formatDate(receipt.registeredAt, 'YYYY-MM-DD HH:mm') || '—' }}
            </template>
            <template v-else>
              应缴未登记
            </template>
          </span>
          <div class="receipt-card-actions">
            <button
              type="button"
              class="receipt-action-btn"
              @click="openDetail(receipt)"
            >
              详情
            </button>
            <button
              v-if="receipt.status === 'unregistered'"
              type="button"
              class="receipt-action-btn is-primary"
              @click="openPay(receipt)"
            >
              登记付款
            </button>
          </div>
        </div>
      </article>

      <div
        v-if="total > pageSize"
        class="receipt-pagination"
      >
        <el-pagination
          v-model:current-page="page"
          :page-size="pageSize"
          :total="total"
          layout="prev, pager, next"
          @current-change="fetchList"
        />
      </div>
    </div>

    <!-- 详情：金额构成、调整留痕、凭证 -->
    <el-dialog
      v-model="detailVisible"
      title="应缴平台详情"
      :width="isMobile ? '100%' : '560px'"
      :fullscreen="isMobile"
      class="receipt-dialog"
      body-class="receipt-dialog-body"
      append-to-body
    >
      <div class="receipt-dialog-content">
        <div class="receipt-dialog-scroll">
          <div
            v-if="detail"
            v-loading="detailLoading"
            class="receipt-detail"
          >
            <el-descriptions
              :column="1"
              border
              size="small"
            >
              <el-descriptions-item label="收款单号">
                {{ detail.receipt.receiptNo }}
              </el-descriptions-item>
              <el-descriptions-item label="状态">
                <el-tag
                  size="small"
                  :type="statusTag(detail.receipt.status)"
                >
                  {{ detail.receipt.statusText }}
                </el-tag>
              </el-descriptions-item>
              <el-descriptions-item label="周期">
                {{ detail.receipt.periodStart }} 至 {{ detail.receipt.periodEnd }}
              </el-descriptions-item>
              <el-descriptions-item label="推广费全额">
                {{ formatCents(detail.receipt.grossAmountCents) }}
              </el-descriptions-item>
              <el-descriptions-item label="退款冲减">
                {{ formatCents(detail.receipt.refundAmountCents) }}
              </el-descriptions-item>
              <el-descriptions-item label="冲正冲减">
                {{ formatCents(detail.receipt.reversalAmountCents) }}
              </el-descriptions-item>
              <el-descriptions-item label="抵扣冲减">
                {{ formatCents(detail.receipt.offsetAmountCents) }}
              </el-descriptions-item>
              <el-descriptions-item label="当前净应收">
                {{ formatCents(detail.receipt.dueAmountCents) }}
              </el-descriptions-item>
              <el-descriptions-item label="已登记付款">
                {{
                  detail.receipt.paidAmountCents === null
                    ? '—'
                    : formatCents(detail.receipt.paidAmountCents)
                }}
              </el-descriptions-item>
              <el-descriptions-item label="付款账户">
                {{ detail.receipt.paidAccount || '—' }}
              </el-descriptions-item>
              <el-descriptions-item label="复核备注">
                {{ detail.receipt.reviewRemark || '—' }}
              </el-descriptions-item>
            </el-descriptions>

            <h4 class="receipt-section-title">
              金额调整留痕
            </h4>
            <div
              v-if="detail.adjustments.length === 0"
              class="receipt-empty"
            >
              暂无调整
            </div>
            <div
              v-for="item in detail.adjustments"
              :key="item.id"
              class="receipt-adjust-row"
            >
              <span>{{ formatDate(item.createdAt, 'YYYY-MM-DD HH:mm') }} · {{ item.source === 'recalculate' ? '系统重算' : '人工调整' }}</span>
              <span>{{ formatCents(item.fromAmountCents) }} → {{ formatCents(item.toAmountCents) }}</span>
            </div>

            <h4 class="receipt-section-title">
              收款凭证
            </h4>
            <div
              v-if="detail.vouchers.length === 0"
              class="receipt-empty"
            >
              暂无凭证
            </div>
            <div
              v-for="voucher in detail.vouchers"
              :key="voucher.id"
              class="receipt-voucher-row"
            >
              <button
                type="button"
                class="receipt-voucher-link"
                @click="handleDownloadVoucher(voucher)"
              >
                {{ voucher.fileName }}
              </button>
              <span>{{ formatDate(voucher.uploadedAt, 'YYYY-MM-DD HH:mm') }}</span>
            </div>
          </div>
        </div>

        <!-- 移动端：贴底操作区，滚动区之外始终可见 -->
        <BottomActionBar
          v-if="isMobile"
          fixed
          align="end"
        >
          <el-button @click="detailVisible = false">
            关闭
          </el-button>
          <el-button
            v-if="detail && detail.receipt.status === 'unregistered'"
            type="primary"
            @click="openPay(detail.receipt)"
          >
            登记付款
          </el-button>
        </BottomActionBar>
      </div>
      <template
        v-if="!isMobile"
        #footer
      >
        <el-button @click="detailVisible = false">
          关闭
        </el-button>
        <el-button
          v-if="detail && detail.receipt.status === 'unregistered'"
          type="primary"
          @click="openPay(detail.receipt)"
        >
          登记付款
        </el-button>
      </template>
    </el-dialog>

    <!-- 登记付款 -->
    <el-dialog
      v-model="payVisible"
      title="登记向平台付款"
      :width="isMobile ? '100%' : '480px'"
      :fullscreen="isMobile"
      class="receipt-dialog"
      body-class="receipt-dialog-body"
      append-to-body
    >
      <div class="receipt-dialog-content">
        <div class="receipt-dialog-scroll">
          <el-form
            :label-position="isMobile ? 'top' : 'right'"
            :label-width="isMobile ? undefined : '96px'"
          >
            <el-form-item label="应缴金额">
              <span>{{ payReceipt ? formatCents(payReceipt.dueAmountCents) : '—' }}</span>
            </el-form-item>
            <el-form-item
              label="付款金额"
              required
            >
              <el-input
                v-model="payForm.amount"
                placeholder="元，须等于应缴金额（一次付清）"
              />
              <div class="receipt-pay-hint">
                须一次付清，登记金额必须等于当前应缴金额，不支持分批累加。
              </div>
            </el-form-item>
            <el-form-item
              label="付款账户"
              required
            >
              <el-input
                v-model="payForm.paidAccount"
                placeholder="如：招商银行 6222****1234"
              />
            </el-form-item>
            <el-form-item label="凭证号">
              <el-input
                v-model="payForm.paidVoucherNo"
                placeholder="银行流水号 / 回单号（可选）"
              />
            </el-form-item>
            <el-form-item label="凭证文件">
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                class="receipt-file-input"
                @change="handleFileChange"
              >
            </el-form-item>
          </el-form>
        </div>

        <!-- 移动端：贴底操作区，键盘弹起时仍在滚动区之外 -->
        <BottomActionBar
          v-if="isMobile"
          fixed
        >
          <el-button @click="payVisible = false">
            取消
          </el-button>
          <el-button
            type="primary"
            :loading="submitting"
            @click="handleSubmitPayment"
          >
            提交登记
          </el-button>
        </BottomActionBar>
      </div>

      <template
        v-if="!isMobile"
        #footer
      >
        <el-button @click="payVisible = false">
          取消
        </el-button>
        <el-button
          type="primary"
          :loading="submitting"
          @click="handleSubmitPayment"
        >
          提交登记
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import type {
  PlatformReceipt,
  PlatformReceiptDetail,
  PlatformReceiptStatus,
  PlatformReceiptVoucher,
} from '@promo/shared/types'
import {
  downloadReceiptVoucher,
  fetchPlatformReceiptDetail,
  fetchPlatformReceipts,
  registerReceiptPayment,
  saveBlob,
  uploadReceiptVoucher,
} from '../api'
import { formatCents, showSettlementError } from '../utils'
import { formatDate } from '@promo/shared/utils/helpers'
import { useIsMobile } from '@promo/shared/composables/useIsMobile'
import BottomActionBar from '@/components/BottomActionBar.vue'

const { isMobile } = useIsMobile()

const STATUS_OPTIONS: Array<{ value: PlatformReceiptStatus; label: string }> = [
  { value: 'unregistered', label: '应缴未登记' },
  { value: 'registered', label: '已登记待确认' },
  { value: 'confirmed', label: '已确认到账' },
]

const statusTag = (status: string) => {
  if (status === 'confirmed') return 'success'
  if (status === 'registered') return 'warning'
  return 'info'
}

const loading = ref(false)
const status = ref('')
const periodRange = ref<string[] | null>(null)
const list = ref<PlatformReceipt[]>([])
const page = ref(1)
const pageSize = ref(10)
const total = ref(0)

async function fetchList(): Promise<void> {
  loading.value = true
  try {
    const result = await fetchPlatformReceipts({
      status: status.value || undefined,
      periodStart: periodRange.value?.[0] || undefined,
      periodEnd: periodRange.value?.[1] || undefined,
      page: page.value,
      pageSize: pageSize.value,
    })
    list.value = result.list || []
    total.value = result.total || 0
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize.value))
    if (page.value > lastPage) {
      page.value = lastPage
      await fetchList()
    }
  } catch (error) {
    showSettlementError(error, '获取应缴记录失败')
  } finally {
    loading.value = false
  }
}

const reload = () => {
  page.value = 1
  fetchList()
}

// 移动端两个单日选择器共用一个区间：任一为空即视为未选择该端，两端都空时清空筛选
const setPeriod = (index: 0 | 1, value: string | null) => {
  const current = periodRange.value ? [...periodRange.value] : ['', '']
  current[index] = value || ''
  periodRange.value = current[0] || current[1] ? current : null
  reload()
}

// ===== 详情 =====
const detailVisible = ref(false)
const detailLoading = ref(false)
const detail = ref<PlatformReceiptDetail | null>(null)

const openDetail = async (receipt: PlatformReceipt) => {
  detailVisible.value = true
  detailLoading.value = true
  detail.value = null
  try {
    detail.value = await fetchPlatformReceiptDetail(receipt.id)
  } catch (error) {
    showSettlementError(error, '加载应缴详情失败')
  } finally {
    detailLoading.value = false
  }
}

// ===== 登记付款 =====
const payVisible = ref(false)
const submitting = ref(false)
const payReceipt = ref<PlatformReceipt | null>(null)
const payForm = reactive({ amount: '', paidAccount: '', paidVoucherNo: '' })
const voucherFile = ref<File | null>(null)

const toCents = (value: string): number | null => {
  const trimmed = String(value || '').trim()
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null
  const [whole, fraction = ''] = trimmed.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

const openPay = (receipt: PlatformReceipt) => {
  payReceipt.value = receipt
  payForm.amount = (receipt.dueAmountCents / 100).toFixed(2)
  payForm.paidAccount = ''
  payForm.paidVoucherNo = ''
  voucherFile.value = null
  detailVisible.value = false
  payVisible.value = true
}

const handleFileChange = (event: Event) => {
  const input = event.target as HTMLInputElement
  voucherFile.value = input.files?.[0] || null
}

const handleSubmitPayment = async () => {
  if (!payReceipt.value || submitting.value) return
  const amountCents = toCents(payForm.amount)
  if (amountCents === null || amountCents <= 0) {
    ElMessage.warning('请输入正确的付款金额')
    return
  }
  if (!payForm.paidAccount.trim()) {
    ElMessage.warning('请填写付款账户摘要')
    return
  }
  const dueCents = payReceipt.value.dueAmountCents
  if (amountCents !== dueCents) {
    const diffYuan = (Math.abs(amountCents - dueCents) / 100).toFixed(2)
    ElMessage.warning(
      `须一次付清：登记金额必须等于应缴 ${(dueCents / 100).toFixed(2)} 元，当前${amountCents > dueCents ? '多付' : '少付'} ${diffYuan} 元`
    )
    return
  }
  submitting.value = true
  try {
    let voucherId = ''
    if (voucherFile.value) {
      try {
        const voucher = await uploadReceiptVoucher(payReceipt.value.id, voucherFile.value)
        voucherId = voucher.id
      } catch (error) {
        showSettlementError(error, '凭证上传失败', 'voucher')
        return
      }
    }
    await registerReceiptPayment(payReceipt.value.id, {
      amountCents,
      paidAccount: payForm.paidAccount.trim(),
      paidVoucherNo: payForm.paidVoucherNo.trim() || undefined,
      voucherId: voucherId || undefined,
    })
    ElMessage.success('付款已登记，等待平台确认到账')
    payVisible.value = false
    await fetchList()
  } catch (error) {
    showSettlementError(error, '登记付款失败', 'register')
  } finally {
    submitting.value = false
  }
}

const handleDownloadVoucher = async (voucher: PlatformReceiptVoucher) => {
  try {
    const blob = await downloadReceiptVoucher(voucher.id)
    saveBlob(blob, voucher.fileName || `收款凭证_${voucher.id}`)
  } catch (error) {
    showSettlementError(error, '下载凭证失败')
  }
}

onMounted(fetchList)
</script>

<style lang="scss" scoped>
.receipt-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.receipt-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.receipt-status {
  width: 150px;
}

.receipt-date {
  max-width: 280px;
}

.receipt-tip {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #909399;
}

.receipt-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 120px;
}

.receipt-card {
  padding: 12px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
}

.receipt-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.receipt-no {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
  overflow-wrap: anywhere;
}

.receipt-period {
  margin: 6px 0 0;
  font-size: 12px;
  color: #606266;
  overflow-wrap: anywhere;
}

.receipt-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 10px;
}

.receipt-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;

  span {
    font-size: 11px;
    color: #909399;
  }

  strong {
    font-size: 14px;
    color: #303133;
    font-variant-numeric: tabular-nums;
  }
}

.receipt-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}

.receipt-meta {
  min-width: 0;
  font-size: 11px;
  color: #909399;
  overflow-wrap: anywhere;
}

.receipt-card-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
}

.receipt-action-btn {
  height: 36px;
  padding: 0 14px;
  font: inherit;
  font-size: 13px;
  color: #409eff;
  cursor: pointer;
  background: #ecf5ff;
  border: 1px solid #b3d8ff;
  border-radius: 8px;

  &.is-primary {
    color: #fff;
    background: #409eff;
    border-color: #409eff;
  }
}

.receipt-pagination {
  display: flex;
  justify-content: center;
  margin-top: 4px;
}

.receipt-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.receipt-section-title {
  margin: 6px 0 0;
  font-size: 13px;
  color: #303133;
}

.receipt-empty {
  font-size: 12px;
  color: #909399;
}

.receipt-adjust-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
  font-size: 12px;
  color: #606266;
  border-bottom: 1px dashed #ebeef5;
}

.receipt-voucher-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
  font-size: 12px;
  color: #909399;
  border-bottom: 1px dashed #ebeef5;
}

.receipt-voucher-link {
  padding: 0;
  font: inherit;
  color: #409eff;
  cursor: pointer;
  background: none;
  border: none;
}

.receipt-file-input {
  font-size: 12px;
}

.receipt-pay-hint {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
  line-height: 1.4;
}

.receipt-dialog-content {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.receipt-dialog-scroll {
  min-height: 0;
}

@media (max-width: 768px) {
  .receipt-toolbar {
    align-items: stretch;

    .receipt-status {
      width: 100%;
    }

    .el-button {
      margin-left: 0;
    }
  }

  /* 起止日期上下排列，避免两个日期框在 360px 下互相挤压 */
  .receipt-date-fields {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  .receipt-date-field {
    width: 100%;
  }

  .receipt-date-sep {
    display: none;
  }

  /* 自定义按钮补足 44px 触控高度（全局规则只覆盖 .el-button） */
  .receipt-action-btn {
    min-height: 44px;
  }

  .receipt-voucher-link {
    min-height: 44px;
  }
}
</style>

<style lang="scss">
/* 全屏弹窗由 teleport 渲染，容器结构用全局样式控制 */
.receipt-dialog.is-fullscreen {
  display: flex;
  flex-direction: column;
  margin: 0;
  overflow: hidden;
  border-radius: 0;
}

.receipt-dialog.is-fullscreen .receipt-dialog-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px 14px 0;
}

.receipt-dialog.is-fullscreen .receipt-dialog-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.receipt-dialog.is-fullscreen .receipt-dialog-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}

.receipt-dialog.is-fullscreen .el-dialog__footer {
  display: none;
}
</style>
