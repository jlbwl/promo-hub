import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useReferralEarnings } from '../composables/useReferralEarnings'
import { get, post } from '@promo/shared/utils/request'
import { showToast } from 'vant'
import type { VerificationView, WalletOverview } from '../types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const wallet: WalletOverview = {
  userId: 'u1',
  availableCents: 50000,
  pendingCents: 3000,
  frozenCents: 2000,
  withdrawnCents: 80000,
  availableYuan: '500.00',
  pendingYuan: '30.00',
  frozenYuan: '20.00',
  withdrawnYuan: '800.00',
  level: {
    currentLevelCode: 'bronze',
    maxLevelCode: 'silver',
    commissionRateBps: 300,
    prepayBonusPoints: 0,
  },
  withdraw: {
    enabled: true,
    minCents: 10000,
    minYuan: '100.00',
    batchDays: '每月 1 号、15 号',
  },
}

const approved: VerificationView = {
  status: 'approved',
  realNameMasked: '张*',
  idCardMasked: '110***********002X',
  submittedAt: '2026-11-01 10:00:00',
  reviewedAt: '2026-11-01 11:00:00',
  rejectReason: '',
}

type EarningsApi = ReturnType<typeof useReferralEarnings>

let api!: EarningsApi
const mountHost = () =>
  mount(
    defineComponent({
      setup() {
        api = useReferralEarnings()
        return () => h('div')
      },
    })
  )

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockToast = vi.mocked(showToast)

function mockApi(options: { wallet?: WalletOverview; verification?: VerificationView } = {}) {
  const currentWallet = options.wallet ?? wallet
  const currentVerification = options.verification ?? approved
  mockGet.mockImplementation((url: string) => {
    if (url === '/referral/wallet') {
      return Promise.resolve({ code: 0, message: 'ok', data: currentWallet })
    }
    if (url === '/referral/verification') {
      return Promise.resolve({ code: 0, message: 'ok', data: currentVerification })
    }
    if (url === '/referral/wallet/records') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { list: [], total: 0, page: 1, pageSize: 10, totalPages: 0 },
      })
    }
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: { list: [], total: 0, page: 1, pageSize: 10, totalPages: 0 },
    })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPost.mockResolvedValue({ code: 0, message: 'ok', data: {} })
  mockApi()
})

describe('我的收益', () => {
  it('四个余额分别下发且互不合并', async () => {
    mountHost()
    await flushPromises()

    expect(api.wallet.value?.availableCents).toBe(50000)
    expect(api.wallet.value?.pendingCents).toBe(3000)
    expect(api.wallet.value?.frozenCents).toBe(2000)
    expect(api.wallet.value?.withdrawnCents).toBe(80000)
    expect(api.wallet.value?.withdraw.minCents).toBe(10000)
  })

  it('未达起提门槛时禁用提现并给出文案', async () => {
    mockApi({
      wallet: { ...wallet, availableCents: 5000, availableYuan: '50.00' },
    })
    mountHost()
    await flushPromises()

    expect(api.canWithdraw.value).toBe(false)
    expect(api.withdrawBlockedReason.value).toContain('100')

    expect(await api.submitWithdraw(5000)).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalled()
  })

  it('实名未通过时拒绝提交提现', async () => {
    mockApi({ verification: { ...approved, status: 'pending' } })
    mountHost()
    await flushPromises()

    expect(api.canWithdraw.value).toBe(true)
    expect(await api.submitWithdraw(20000)).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('请先完成实名认证并通过审核')
  })

  it('提交提现携带幂等键并在成功后刷新账本', async () => {
    mountHost()
    await flushPromises()
    mockGet.mockClear()

    api.prepareWithdraw()
    expect(await api.submitWithdraw(20000)).toBe(true)

    expect(mockPost).toHaveBeenCalledTimes(1)
    const [url, body] = mockPost.mock.calls[0] as [
      string,
      { amountCents: number; idempotencyKey: string },
    ]
    expect(url).toBe('/referral/withdraw')
    expect(body.amountCents).toBe(20000)
    expect(body.idempotencyKey).toMatch(/^wd_\d+_[a-z0-9]+$/)
    expect(mockGet).toHaveBeenCalledWith('/referral/wallet')
    expect(mockGet).toHaveBeenCalledWith('/referral/wallet/records', { page: 1, pageSize: 10 })
    expect(mockGet).toHaveBeenCalledWith('/referral/withdrawals', { page: 1, pageSize: 10 })
  })

  it('超过可提现余额时不发请求', async () => {
    mountHost()
    await flushPromises()

    expect(await api.submitWithdraw(50001)).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('可提现余额不足')
  })
})