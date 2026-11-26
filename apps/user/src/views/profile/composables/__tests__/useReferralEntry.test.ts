import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { useReferralEntry } from '../useReferralEntry'
import { get } from '@promo/shared/utils/request'
import type { ReferralFeatures } from '../../../referral/types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

const mockGet = vi.mocked(get)

const allOn: ReferralFeatures = {
  bindEnabled: true,
  node1Enabled: true,
  levelEnabled: true,
  prepayBonusEnabled: true,
  shareEnabled: true,
  shareMode: 'live',
  withdrawEnabled: true,
  inviteCenterVisible: true,
  earningsVisible: true,
}

let api!: ReturnType<typeof useReferralEntry>

const mountHost = () =>
  mount(
    defineComponent({
      setup() {
        api = useReferralEntry()
        return () => h('div')
      },
    })
  )

beforeEach(() => {
  vi.clearAllMocks()
})

describe('个人中心拉新入口', () => {
  it('服务端开启时显示邀请中心与我的收益', async () => {
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: allOn })
    mountHost()

    await api.load()

    expect(mockGet).toHaveBeenCalledWith('/referral/features')
    expect(api.visible.value).toBe(true)
    expect(api.earningsVisible.value).toBe(true)
  })

  it('灰度关闭时两个入口都不显示', async () => {
    mockGet.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { ...allOn, inviteCenterVisible: false, earningsVisible: false },
    })
    mountHost()

    await api.load()

    expect(api.visible.value).toBe(false)
    expect(api.earningsVisible.value).toBe(false)
  })

  it('开关接口失败时按关闭处理', async () => {
    mockGet.mockRejectedValue(new Error('boom'))
    mountHost()

    await api.load()

    expect(api.visible.value).toBe(false)
    expect(api.earningsVisible.value).toBe(false)
  })
})