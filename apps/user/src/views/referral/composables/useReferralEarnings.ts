import { logger } from '@promo/shared/utils/logger'
import { computed, onMounted, ref } from 'vue'
import { showToast } from 'vant'
import { get, post } from '@promo/shared/utils/request'
import { getErrorMessage } from '@promo/shared/utils/errors'
import type {
  Paged,
  VerificationView,
  WalletOverview,
  WalletRecord,
  WithdrawalRecord,
} from '../types'

const RECORD_PAGE_SIZE = 10
const WITHDRAWAL_PAGE_SIZE = 10

const newIdempotencyKey = (): string =>
  `wd_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`

export function useReferralEarnings() {
  const wallet = ref<WalletOverview | null>(null)
  const verification = ref<VerificationView | null>(null)
  const records = ref<WalletRecord[]>([])
  const recordType = ref('')
  const recordPage = ref(1)
  const recordTotal = ref(0)
  const recordPages = computed(() => Math.max(1, Math.ceil(recordTotal.value / RECORD_PAGE_SIZE)))
  const withdrawals = ref<WithdrawalRecord[]>([])
  const withdrawalPage = ref(1)
  const withdrawalTotal = ref(0)
  const withdrawalPages = computed(() =>
    Math.max(1, Math.ceil(withdrawalTotal.value / WITHDRAWAL_PAGE_SIZE))
  )
  const activeTab = ref<'records' | 'withdrawals'>('records')
  const loading = ref(false)
  const loadError = ref('')
  const refreshing = ref(false)
  const submitting = ref(false)
  let withdrawKey = ''

  const canWithdraw = computed(() => {
    const current = wallet.value
    if (!current || !current.withdraw.enabled) return false
    return current.availableCents >= current.withdraw.minCents
  })

  const withdrawBlockedReason = computed(() => {
    const current = wallet.value
    if (!current) return ''
    if (!current.withdraw.enabled) return '提现功能暂未开放'
    if (current.availableCents < current.withdraw.minCents) {
      return `满 ${current.withdraw.minYuan} 元可提现`
    }
    return ''
  })

  const loadWallet = async (): Promise<boolean> => {
    try {
      const res = await get<WalletOverview>('/referral/wallet')
      if (res.data) wallet.value = res.data
      return true
    } catch (error) {
      logger.error('获取拉新钱包失败:', error)
      return false
    }
  }

  const loadVerification = async (): Promise<boolean> => {
    try {
      const res = await get<VerificationView>('/referral/verification')
      verification.value = res.data || null
      return true
    } catch (error) {
      logger.warn('获取实名状态失败:', error)
      verification.value = null
      return false
    }
  }

  const loadRecords = async (targetPage = recordPage.value): Promise<boolean> => {
    try {
      const res = await get<Paged<WalletRecord>>('/referral/wallet/records', {
        page: targetPage,
        pageSize: RECORD_PAGE_SIZE,
        ...(recordType.value ? { type: recordType.value } : {}),
      })
      if (res.data) {
        records.value = res.data.list || []
        recordTotal.value = res.data.total || 0
        recordPage.value = targetPage
      }
      return true
    } catch (error) {
      logger.error('获取收益明细失败:', error)
      return false
    }
  }

  const loadWithdrawals = async (targetPage = withdrawalPage.value): Promise<boolean> => {
    try {
      const res = await get<Paged<WithdrawalRecord>>('/referral/withdrawals', {
        page: targetPage,
        pageSize: WITHDRAWAL_PAGE_SIZE,
      })
      if (res.data) {
        withdrawals.value = res.data.list || []
        withdrawalTotal.value = res.data.total || 0
        withdrawalPage.value = targetPage
      }
      return true
    } catch (error) {
      logger.error('获取提现记录失败:', error)
      return false
    }
  }

  const init = async () => {
    loading.value = true
    loadError.value = ''
    const [walletOk, recordsOk, withdrawalsOk] = await Promise.all([
      loadWallet(),
      loadRecords(1),
      loadWithdrawals(1),
    ])
    await loadVerification()
    if (!walletOk && !recordsOk && !withdrawalsOk) {
      loadError.value = '收益信息加载失败，请稍后重试'
    }
    loading.value = false
  }

  const refresh = async () => {
    const [walletOk, recordsOk, withdrawalsOk] = await Promise.all([
      loadWallet(),
      loadRecords(recordPage.value),
      loadWithdrawals(withdrawalPage.value),
      loadVerification(),
    ])
    if (!walletOk || !recordsOk || !withdrawalsOk) {
      showToast('刷新失败，请稍后重试')
    }
    refreshing.value = false
  }

  const retry = async () => {
    await init()
  }

  const changeRecordType = async (type: string) => {
    recordType.value = type
    recordPage.value = 1
    await loadRecords(1)
  }

  const changeRecordPage = async (target: number) => {
    if (target === recordPage.value || target < 1 || target > recordPages.value) return
    await loadRecords(target)
  }

  const changeWithdrawalPage = async (target: number) => {
    if (target === withdrawalPage.value || target < 1 || target > withdrawalPages.value) return
    await loadWithdrawals(target)
  }

  /** 每次打开弹窗或修改金额都换新键，避免复用到旧申请的幂等键 */
  const prepareWithdraw = () => {
    withdrawKey = newIdempotencyKey()
  }

  const submitWithdraw = async (amountCents: number): Promise<boolean> => {
    const current = wallet.value
    if (!current) return false
    if (!current.withdraw.enabled) {
      showToast('提现功能暂未开放')
      return false
    }
    if (verification.value?.status !== 'approved') {
      showToast('请先完成实名认证并通过审核')
      return false
    }
    if (!Number.isSafeInteger(amountCents) || amountCents < current.withdraw.minCents) {
      showToast(`单笔提现不能低于 ${current.withdraw.minYuan} 元`)
      return false
    }
    if (amountCents > current.availableCents) {
      showToast('可提现余额不足')
      return false
    }
    if (!withdrawKey) prepareWithdraw()
    submitting.value = true
    try {
      await post('/referral/withdraw', { amountCents, idempotencyKey: withdrawKey })
      withdrawKey = ''
      showToast('提现申请已提交')
      await Promise.all([loadWallet(), loadRecords(1), loadWithdrawals(1)])
      return true
    } catch (error) {
      logger.warn('提现申请失败:', error)
      showToast(getErrorMessage(error, '提现申请失败'))
      return false
    } finally {
      submitting.value = false
    }
  }

  onMounted(init)

  return {
    wallet,
    verification,
    records,
    recordType,
    recordPage,
    recordTotal,
    recordPages,
    withdrawals,
    withdrawalPage,
    withdrawalTotal,
    withdrawalPages,
    activeTab,
    loading,
    loadError,
    refreshing,
    submitting,
    canWithdraw,
    withdrawBlockedReason,
    init,
    refresh,
    retry,
    changeRecordType,
    changeRecordPage,
    changeWithdrawalPage,
    prepareWithdraw,
    submitWithdraw,
  }
}