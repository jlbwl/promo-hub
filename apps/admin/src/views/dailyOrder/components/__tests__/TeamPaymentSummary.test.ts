import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn() },
}))

import { get } from '@promo/shared/utils/request'
import TeamPaymentSummary from '../TeamPaymentSummary.vue'
import type { DailyOrderTeamPayment } from '../../types'

const ElDialogStub = defineComponent({
  name: 'ElDialog',
  props: { modelValue: Boolean, title: { type: String, default: '' } },
  emits: ['update:modelValue'],
  setup(props, { slots }) {
    return () =>
      props.modelValue
        ? h('div', { class: 'el-dialog-stub' }, [slots.default?.()])
        : null
  },
})

const mountSummary = (props: {
  teamName?: string
  teamUserId?: string
  payment?: DailyOrderTeamPayment | null
}) =>
  mount(TeamPaymentSummary, {
    props: { teamName: '团队A', ...props },
    global: {
      stubs: {
        ElDialog: ElDialogStub,
        ElTag: defineComponent({ name: 'ElTag', setup: (_, { slots }) => () => h('span', slots.default?.()) }),
        ElButton: defineComponent({ name: 'ElButton', setup: (_, { slots }) => () => h('button', slots.default?.()) }),
        ElImage: defineComponent({ name: 'ElImage', setup: () => () => h('img') }),
      },
    },
  })

const payment = (overrides: Partial<DailyOrderTeamPayment> = {}): DailyOrderTeamPayment => ({
  teamUserId: 'u_team',
  contactName: '张三',
  payMethod: 'alipay',
  payMethodLabel: '支付宝',
  alipayAccountMasked: '138****8000',
  cardNoMasked: '**** **** **** 7890',
  hasAlipayQr: true,
  hasWechatQr: false,
  ...overrides,
})

beforeEach(() => {
  vi.mocked(get).mockReset()
})

describe('TeamPaymentSummary', () => {
  it('未建卡时提示未填写', () => {
    const wrapper = mountSummary({ payment: null })
    expect(wrapper.text()).toContain('该团队未填写收款信息')
  })

  it('payment 未下发（读取失败）时不渲染，避免误报未填写', () => {
    const wrapper = mountSummary({ payment: undefined })
    expect(wrapper.find('.team-payment').exists()).toBe(false)
  })

  it('默认只展示脱敏摘要', () => {
    const wrapper = mountSummary({ payment: payment() })
    const text = wrapper.text()
    expect(text).toContain('张三')
    expect(text).toContain('支付宝 138****8000')
    expect(text).not.toContain('卡号/备注')
    expect(text).toContain('支付宝码')
    expect(text).not.toContain('13800138000')
  })

  it('点击查看完整后按团队拉取完整收款信息', async () => {
    vi.mocked(get).mockResolvedValue({
      data: {
        card: {
          id: 'cust_1',
          groupName: '团队A',
          contactName: '张三',
          alipayAccount: '13800138000',
          cardNo: '招商银行 6222 0212 3456 7890',
          alipayQrUrl: '/uploads/qrcodes/a.png',
          wechatQrUrl: '',
        },
      },
    } as never)

    const wrapper = mountSummary({ payment: payment() })
    await wrapper.find('.team-payment-more').trigger('click')
    await flushPromises()

    expect(get).toHaveBeenCalledWith('/admin/customers/by-team/u_team')
    const dialog = wrapper.find('.el-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('13800138000')
    expect(dialog.text()).not.toContain('备注/卡号')
    expect(dialog.text()).not.toContain('招商银行 6222 0212 3456 7890')
  })
})
