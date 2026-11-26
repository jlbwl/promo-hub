import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useReferralCenter } from '../composables/useReferralCenter'
import { get } from '@promo/shared/utils/request'
import type { InviteeRelation, ReferralOverview } from '../types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const overview: ReferralOverview = {
  inviteCode: 'ABCD2345',
  invitePath: '/user/r/ABCD2345',
  totalInviteCount: 3,
  validInviteCount: 1,
  pendingInviteCount: 2,
  level: {
    currentLevelCode: 'bronze',
    maxLevelCode: 'bronze',
    commissionRateBps: 300,
    prepayBonusPoints: 0,
  },
  rewards: {
    node1Cents: 2000,
    node2Cents: 10000,
    node2OrderTarget: 3,
    node2WindowDays: 90,
    observationDays: 7,
  },
  features: {
    bindEnabled: true,
    node1Enabled: true,
    levelEnabled: false,
    prepayBonusEnabled: false,
    shareEnabled: false,
    shareMode: 'off',
    withdrawEnabled: false,
    inviteCenterVisible: true,
    earningsVisible: true,
  },
}

const relation: InviteeRelation = {
  id: 'rel_1',
  inviteePhoneMasked: '138****1111',
  status: 'active',
  node1Status: 'passed',
  node2Status: 'waiting',
  observeStatus: 'passed',
  boundAt: '2026-11-01 10:00:00',
}

type CenterApi = ReturnType<typeof useReferralCenter>

let api!: CenterApi
const mountHost = () =>
  mount(
    defineComponent({
      setup() {
        api = useReferralCenter()
        return () => h('div')
      },
    })
  )

const mockGet = vi.mocked(get)

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockImplementation((url: string) => {
    if (url === '/referral/me') {
      return Promise.resolve({ code: 0, message: 'ok', data: overview })
    }
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: { list: [relation], total: 25, page: 1, pageSize: 10, totalPages: 3 },
    })
  })
})

describe('邀请中心', () => {
  it('首次加载邀请码、统计与关系列表', async () => {
    mountHost()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/referral/me')
    expect(mockGet).toHaveBeenCalledWith('/referral/relations', { page: 1, pageSize: 10 })
    expect(api.overview.value?.inviteCode).toBe('ABCD2345')
    expect(api.shareUrl.value).toBe(`${window.location.origin}/user/r/ABCD2345`)
    expect(api.relations.value).toHaveLength(1)
    expect(api.relationTotal.value).toBe(25)
    expect(api.loadError.value).toBe('')
  })

  it('关系列表按页切换并丢弃越界页码', async () => {
    mountHost()
    await flushPromises()

    await api.changeRelationPage(2)

    expect(mockGet).toHaveBeenLastCalledWith('/referral/relations', { page: 2, pageSize: 10 })
    expect(api.relationPage.value).toBe(2)

    await api.changeRelationPage(9)
    expect(api.relationPage.value).toBe(2)
  })

  it('邀请信息与关系都加载失败时进入可重试错误态', async () => {
    mockGet.mockRejectedValue(new Error('network down'))

    mountHost()
    await flushPromises()

    expect(api.loadError.value).toContain('加载失败')

    mockGet.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/referral/me'
          ? { code: 0, message: 'ok', data: overview }
          : { code: 0, message: 'ok', data: { list: [], total: 0 } }
      )
    )
    await api.retry()

    expect(api.loadError.value).toBe('')
    expect(api.overview.value?.inviteCode).toBe('ABCD2345')
  })
})