<template>
  <div class="earnings-page">
    <van-nav-bar
      title="我的收益"
      left-arrow
      @click-left="router.back()"
    />

    <van-pull-refresh
      v-model="refreshing"
      @refresh="refresh"
    >
      <div
        v-if="loading"
        class="state-block"
      >
        <van-loading size="22" />
      </div>

      <div
        v-else-if="loadError"
        class="state-block"
      >
        <p class="state-text">
          {{ loadError }}
        </p>
        <van-button
          size="small"
          plain
          @click="retry"
        >
          重新加载
        </van-button>
      </div>

      <template v-else-if="wallet">
        <!-- 四个余额分开呈现：可提现单独突出，待结算/冻结/已提现各自成项 -->
        <section class="wallet-hero">
          <div class="hero-top">
            <div>
              <span class="available-label">可提现（元）</span>
              <p class="available-amount">
                {{ wallet.availableYuan }}
              </p>
            </div>
            <van-button
              size="small"
              round
              type="primary"
              :disabled="!canWithdraw"
              @click="openWithdraw"
            >
              提现
            </van-button>
          </div>
          <p
            v-if="withdrawBlockedReason"
            class="hero-hint"
          >
            {{ withdrawBlockedReason }}
          </p>

          <div class="bucket-grid">
            <div class="bucket-item">
              <span class="bucket-value">{{ wallet.pendingYuan }}</span>
              <span class="bucket-label">待结算</span>
            </div>
            <div class="bucket-item">
              <span class="bucket-value">{{ wallet.frozenYuan }}</span>
              <span class="bucket-label">冻结中</span>
            </div>
            <div class="bucket-item">
              <span class="bucket-value">{{ wallet.withdrawnYuan }}</span>
              <span class="bucket-label">已提现</span>
            </div>
          </div>

          <p class="level-line">
            当前等级 {{ levelName(wallet.level.currentLevelCode) }} · 锁定分成率
            {{ formatRate(wallet.level.commissionRateBps) }}
          </p>
          <p
            v-if="wallet.level.frozenReason"
            class="frozen-line"
          >
            预付加成已暂停：{{ wallet.level.frozenReason }}
          </p>
        </section>

        <div class="wallet-tip">
          {{ walletTip }}
        </div>

        <div class="ledger-switch">
          <button
            type="button"
            class="ledger-tab"
            :class="{ active: activeTab === 'records' }"
            @click="activeTab = 'records'"
          >
            收益明细
          </button>
          <button
            type="button"
            class="ledger-tab"
            :class="{ active: activeTab === 'withdrawals' }"
            @click="activeTab = 'withdrawals'"
          >
            提现记录
          </button>
        </div>

        <template v-if="activeTab === 'records'">
          <div class="filter-bar">
            <CategoryList
              :categories="recordTypeCategories"
              :active-category="activeRecordTypeId"
              @select="selectRecordType"
            />
          </div>

          <div
            v-if="records.length === 0"
            class="empty-block"
          >
            暂无收益明细
          </div>
          <div
            v-else
            class="ledger-list"
          >
            <div
              v-for="record in records"
              :key="record.id"
              class="ledger-item"
            >
              <div class="ledger-main">
                <p class="ledger-title">
                  {{ recordTypeLabel(record.type) }}
                  <van-tag
                    :type="recordTagType(record.status)"
                    round
                  >
                    {{ recordStatusLabel(record.status) }}
                  </van-tag>
                </p>
                <p class="ledger-meta">
                  {{ record.remark || '拉新收益' }}
                </p>
                <p class="ledger-time">
                  结算日 {{ record.settleDate || '—' }} · 产生于
                  {{ formatDate(record.createdAt, 'YYYY-MM-DD HH:mm') }}
                </p>
              </div>
              <div class="ledger-amount">
                <span :class="{ 'is-negative': record.direction < 0 }">
                  {{ record.direction < 0 ? '-' : '+' }}¥{{ record.amountYuan }}
                </span>
              </div>
            </div>
          </div>

          <div
            v-if="recordTotal > 10"
            class="pager-block"
          >
            <van-pagination
              :model-value="recordPage"
              :total-items="recordTotal"
              :items-per-page="10"
              :show-page-size="3"
              @change="changeRecordPage"
            />
          </div>
        </template>

        <template v-else>
          <div
            v-if="withdrawals.length === 0"
            class="empty-block"
          >
            暂无提现记录
          </div>
          <div
            v-else
            class="ledger-list"
          >
            <div
              v-for="item in withdrawals"
              :key="item.id"
              class="ledger-item"
            >
              <div class="ledger-main">
                <p class="ledger-title">
                  ¥{{ item.amountYuan }}
                  <van-tag
                    :type="withdrawalTagType(item.status)"
                    round
                  >
                    {{ withdrawalStatusLabel(item.status) }}
                  </van-tag>
                </p>
                <p class="ledger-meta">
                  {{ item.payMethod || '收款账户' }} · {{ item.accountNoMasked || '—' }}
                </p>
                <p class="ledger-time">
                  申请于 {{ formatDate(item.appliedAt, 'YYYY-MM-DD HH:mm') }}
                  <template v-if="item.failReason">
                    · {{ item.failReason }}
                  </template>
                </p>
              </div>
            </div>
          </div>

          <div
            v-if="withdrawalTotal > 10"
            class="pager-block"
          >
            <van-pagination
              :model-value="withdrawalPage"
              :total-items="withdrawalTotal"
              :items-per-page="10"
              :show-page-size="3"
              @change="changeWithdrawalPage"
            />
          </div>
        </template>

        <div class="commission-link">
          <van-cell
            title="订单佣金"
            label="订单佣金与拉新收益分栏统计，前往佣金页查看"
            is-link
            @click="router.push('/commissions')"
          />
        </div>
      </template>
    </van-pull-refresh>

    <!-- 提现申请：金额与幂等键同源，防止重复点击产生两笔冻结 -->
    <van-popup
      v-model:show="withdrawVisible"
      round
      position="bottom"
      class="withdraw-popup"
    >
      <div
        v-if="wallet"
        class="withdraw-panel"
      >
        <h3 class="withdraw-title">
          申请提现
        </h3>
        <p class="withdraw-available">
          可提现 ¥{{ wallet.availableYuan }}
        </p>

        <template v-if="verificationApproved">
          <van-field
            v-model="withdrawAmount"
            type="number"
            label="提现金额"
            placeholder="请输入提现金额"
            input-align="right"
            @update:model-value="handleAmountChange"
          />
          <p class="withdraw-hint">
            {{ withdrawHint }}
          </p>
          <p class="withdraw-hint">
            将打款至「收款信息」中的支付宝账号，请确认账号与收款人姓名一致。
          </p>
          <p
            v-if="amountError"
            class="withdraw-error"
          >
            {{ amountError }}
          </p>
          <van-button
            block
            round
            type="primary"
            :loading="submitting"
            class="withdraw-submit"
            @click="handleWithdraw"
          >
            确认提现
          </van-button>
        </template>

        <template v-else>
          <p class="withdraw-block">
            提现前需完成实名认证{{ verificationStatusSuffix }}
          </p>
          <van-button
            block
            round
            type="primary"
            class="withdraw-submit"
            @click="goVerification"
          >
            去实名认证
          </van-button>
        </template>
      </div>
    </van-popup>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { formatDate } from '@promo/shared/utils/helpers'
import CategoryList from '../../components/CategoryList.vue'
import { useReferralEarnings } from './composables/useReferralEarnings'
import {
  WALLET_RECORD_STATUS_LABELS,
  WALLET_RECORD_TYPE_LABELS,
  WITHDRAW_STATUS_LABELS,
  formatBatchDays,
  formatRate,
  parseYuanToCents,
} from './types'

const router = useRouter()
const {
  wallet,
  verification,
  records,
  recordType,
  recordPage,
  recordTotal,
  withdrawals,
  withdrawalPage,
  withdrawalTotal,
  activeTab,
  loading,
  loadError,
  refreshing,
  submitting,
  canWithdraw,
  withdrawBlockedReason,
  refresh,
  retry,
  changeRecordType,
  changeRecordPage,
  changeWithdrawalPage,
  prepareWithdraw,
  submitWithdraw,
} = useReferralEarnings()

const LEVEL_NAMES: Record<string, string> = {
  bronze: '青铜',
  silver: '白银',
  gold: '黄金',
  diamond: '钻石',
  black: '黑卡',
}

const levelName = (code: string) => LEVEL_NAMES[code] || code || '青铜'

const batchDaysText = computed(() => formatBatchDays(wallet.value?.withdraw.batchDays || ''))
const walletTip = computed(() => {
  const current = wallet.value
  if (!current) return ''
  const batch = batchDaysText.value ? `，每月 ${batchDaysText.value}生成打款批次` : ''
  return `单笔满 ${current.withdraw.minYuan} 元可提现${batch}`
})
const withdrawHint = computed(() => {
  const current = wallet.value
  if (!current) return ''
  const batch = batchDaysText.value ? `，每月 ${batchDaysText.value}打款` : ''
  return `单笔最低 ¥${current.withdraw.minYuan}${batch}`
})

const recordTypeCategories = [
  { id: 'all', name: '全部', value: '' },
  { id: 'invite_node1', name: '节点 1', value: 'invite_node1' },
  { id: 'invite_node2', name: '节点 2', value: 'invite_node2' },
  { id: 'referral_share', name: '分成', value: 'referral_share' },
  { id: 'referral_reversal', name: '冲正', value: 'referral_reversal' },
  { id: 'admin_adjust', name: '调整', value: 'admin_adjust' },
]

const activeRecordTypeId = computed(() => recordType.value || 'all')

const recordTypeLabel = (type: string) => WALLET_RECORD_TYPE_LABELS[type] || type
const recordStatusLabel = (status: string) => WALLET_RECORD_STATUS_LABELS[status] || status
const withdrawalStatusLabel = (status: string) => WITHDRAW_STATUS_LABELS[status] || status

const recordTagType = (status: string): 'success' | 'warning' | 'danger' | 'primary' => {
  if (status === 'pending') return 'warning'
  if (status === 'canceled') return 'danger'
  return 'success'
}

const withdrawalTagType = (status: string): 'success' | 'warning' | 'danger' | 'primary' => {
  if (status === 'paid') return 'success'
  if (status === 'approved' || status === 'applied') return 'warning'
  if (status === 'canceled' || status === 'failed') return 'danger'
  return 'primary'
}

const verificationApproved = computed(() => verification.value?.status === 'approved')
const verificationStatusSuffix = computed(() => {
  if (verification.value?.status === 'pending') return '（当前审核中）'
  if (verification.value?.status === 'rejected') return '（上次审核未通过，请重新提交）'
  return ''
})

const withdrawVisible = ref(false)
const withdrawAmount = ref('')

const amountCents = computed(() => parseYuanToCents(withdrawAmount.value))
const amountError = computed(() => {
  if (!withdrawAmount.value.trim()) return ''
  if (amountCents.value === null) return '请输入有效金额，最多两位小数'
  if (!wallet.value) return ''
  if (amountCents.value < wallet.value.withdraw.minCents) {
    return `单笔提现不能低于 ¥${wallet.value.withdraw.minYuan}`
  }
  if (amountCents.value > wallet.value.availableCents) return '可提现余额不足'
  return ''
})

const selectRecordType = (id: string) => {
  const category = recordTypeCategories.find((item) => item.id === id)
  void changeRecordType(category?.value || '')
}

const openWithdraw = () => {
  if (!wallet.value) return
  if (!canWithdraw.value) {
    showToast(withdrawBlockedReason.value || '暂不可提现')
    return
  }
  withdrawAmount.value = ''
  prepareWithdraw()
  withdrawVisible.value = true
}

const handleAmountChange = () => {
  // 金额变化后换新幂等键，避免改额后复用到上一笔申请
  prepareWithdraw()
}

const handleWithdraw = async () => {
  if (amountError.value) {
    showToast(amountError.value)
    return
  }
  const cents = amountCents.value
  if (cents === null) {
    showToast('请输入有效金额')
    return
  }
  const success = await submitWithdraw(cents)
  if (success) {
    withdrawVisible.value = false
    withdrawAmount.value = ''
  }
}

const goVerification = () => {
  withdrawVisible.value = false
  router.push('/referral/verification')
}
</script>

<style scoped lang="scss">
.earnings-page {
  min-height: 100%;
  padding-bottom: calc(24px + env(safe-area-inset-bottom));
  background: var(--paper);
}

.state-block {
  display: grid;
  min-height: 40vh;
  color: var(--muted);
  place-content: center;
  justify-items: center;
  gap: 12px;
}

.state-text {
  margin: 0;
  font-size: 12px;
}

.wallet-hero {
  margin: 14px;
  padding: 18px 16px;
  border: 1px solid var(--mast-line);
  border-radius: 16px;
  background: var(--mast);
}

.hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.available-label {
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--mast-muted);
}

.available-amount {
  margin: 6px 0 0;
  font-size: 34px;
  font-weight: 750;
  line-height: 1;
  letter-spacing: -0.02em;
  color: var(--amount);
  font-variant-numeric: tabular-nums;
}

.hero-hint {
  margin: 8px 0 0;
  font-size: 10.5px;
  color: var(--warn);
}

.bucket-grid {
  display: flex;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--mast-line);
}

.bucket-item {
  flex: 1;
  text-align: center;

  & + & {
    border-left: 1px solid var(--mast-line);
  }
}

.bucket-value {
  display: block;
  font-size: 17px;
  font-weight: 650;
  color: var(--mast-ink);
  font-variant-numeric: tabular-nums;
}

.bucket-label {
  display: block;
  margin-top: 4px;
  font-size: 10px;
  color: var(--mast-muted);
}

.level-line,
.frozen-line {
  margin: 12px 0 0;
  font-size: 10.5px;
  color: var(--mast-muted);
}

.frozen-line {
  margin-top: 4px;
  color: var(--warn);
}

.wallet-tip {
  margin: 0 14px;
  font-size: 10px;
  line-height: 1.5;
  color: var(--muted);
}

.ledger-switch {
  display: flex;
  margin: 14px 14px 0;
  padding: 3px;
  border: 1px solid var(--line);
  border-radius: var(--r-full);
  background: var(--surface-2);
}

.ledger-tab {
  flex: 1;
  height: 30px;
  padding: 0;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--muted);
  background: transparent;
  border: 0;
  border-radius: var(--r-full);
  transition: all var(--duration) var(--ease);

  &.active {
    color: var(--surface);
    background: var(--brand);
  }
}

.filter-bar,
.ledger-list,
.empty-block,
.pager-block,
.commission-link {
  margin: 10px 14px 0;
}

.filter-bar {
  margin-top: 4px;
}

.empty-block {
  padding: 28px 0;
  text-align: center;
  font-size: 11px;
  color: var(--faint);
}

.ledger-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  margin-bottom: 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);
}

.ledger-main {
  flex: 1;
  min-width: 0;
}

.ledger-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.ledger-meta,
.ledger-time {
  margin: 3px 0 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--muted);
}

.ledger-time {
  font-size: 10px;
  color: var(--faint);
}

.ledger-amount {
  flex: none;
  font-size: 15px;
  font-weight: 700;
  color: var(--success);
  font-variant-numeric: tabular-nums;

  .is-negative {
    color: var(--danger);
  }
}

.pager-block {
  :deep(.van-pagination) {
    padding: 0;
  }
}

.commission-link {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface);

  :deep(.van-cell) {
    font-size: 13px;
  }
}

.withdraw-popup {
  background: var(--paper);
}

.withdraw-panel {
  padding: 20px 18px calc(20px + env(safe-area-inset-bottom));
}

.withdraw-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  color: var(--ink);
}

.withdraw-available {
  margin: 6px 0 14px;
  font-size: 11px;
  color: var(--muted);
}

.withdraw-hint {
  margin: 8px 0 0;
  font-size: 10px;
  color: var(--muted);
}

.withdraw-error {
  margin: 8px 0 0;
  font-size: 10.5px;
  color: var(--danger);
}

.withdraw-block {
  margin: 6px 0 16px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink);
}

.withdraw-submit {
  margin-top: 16px;
  height: 42px;
  font-size: 13px;
}

@include desktop {
  .earnings-page > :deep(.van-nav-bar),
  .earnings-page > :deep(.van-pull-refresh) {
    max-width: 720px;
    margin-right: auto;
    margin-left: auto;
  }

  .withdraw-popup {
    max-width: 640px;
    right: 0;
    left: 0;
    margin: 0 auto;
  }
}
</style>