import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useReferralVerification } from '../composables/useReferralVerification'
import { get, post } from '@promo/shared/utils/request'
import { showToast } from 'vant'
import type { VerificationView } from '../types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const approved: VerificationView = {
  status: 'approved',
  realNameMasked: '张*',
  idCardMasked: '110***********002X',
  submittedAt: '2026-11-01 10:00:00',
  reviewedAt: '2026-11-01 11:00:00',
  rejectReason: '',
}

const pending: VerificationView = {
  ...approved,
  status: 'pending',
  realNameMasked: '张*',
  reviewedAt: null,
}

type VerificationApi = ReturnType<typeof useReferralVerification>

let api!: VerificationApi
const mountHost = () =>
  mount(
    defineComponent({
      setup() {
        api = useReferralVerification()
        return () => h('div')
      },
    })
  )

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockToast = vi.mocked(showToast)

beforeEach(() => {
  vi.clearAllMocks()
  mockPost.mockResolvedValue({ code: 0, message: 'ok', data: pending })
})

describe('实名认证', () => {
  it('已通过时仅展示掩码信息且不可再次编辑', async () => {
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: approved })
    mountHost()
    await flushPromises()

    expect(api.status.value).toBe('approved')
    expect(api.statusText.value).toBe('已通过')
    expect(api.editable.value).toBe(false)
    expect(api.view.value?.realNameMasked).toBe('张*')
  })

  it('非法身份证号在前端拦截，不请求接口', async () => {
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: { ...approved, status: 'none' } })
    mountHost()
    await flushPromises()

    api.form.realName = '张三'
    api.form.idCard = '123456'

    expect(await api.submit()).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('请输入正确的 18 位身份证号')
  })

  it('提交时规范化身份证末位 X 并清空表单', async () => {
    mockGet.mockResolvedValue({ code: 0, message: 'ok', data: { ...approved, status: 'none' } })
    mountHost()
    await flushPromises()

    api.form.realName = ' 张三 '
    api.form.idCard = '11010519491231002x '

    expect(await api.submit()).toBe(true)

    expect(mockPost).toHaveBeenCalledWith('/referral/verification', {
      realName: '张三',
      idCard: '11010519491231002X',
    })
    expect(api.view.value?.status).toBe('pending')
    expect(api.form.realName).toBe('')
    expect(api.form.idCard).toBe('')
    expect(mockToast).toHaveBeenCalledWith('实名资料已提交')
  })
})