/**
 * RecordList 操作按钮可见性测试：非待审核状态不得出现必然失败的按钮
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import RecordList from '../components/RecordList.vue'
import type { Order } from '@promo/shared/types'

vi.mock('vant', () => ({
  showToast: vi.fn(),
}))

const VanSwipeCellStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), h('div', { class: 'right-slot' }, slots.right?.())])
  },
})

const VanButtonStub = defineComponent({
  props: { text: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  setup(props) {
    return () => h('button', { disabled: props.disabled }, props.text)
  },
})

const VanTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', slots.default?.())
  },
})

const createOrder = (status: Order['status'], overrides: Partial<Order> = {}): Order => ({
  id: `o_${status}`,
  productId: 'p_1',
  productName: '测试产品',
  productPrice: 100,
  status,
  createdAt: '',
  updatedAt: '',
  ...overrides,
} as unknown as Order)

const mountList = (status: Order['status'], overrides: Partial<Order> = {}) =>
  mount(RecordList, {
    props: {
      records: [createOrder(status, overrides)],
      loading: false,
      page: 1,
      total: 1,
      pageSize: 10,
    },
    global: {
      stubs: {
        'van-swipe-cell': VanSwipeCellStub,
        'van-button': VanButtonStub,
        'van-tag': VanTagStub,
        'van-empty': true,
        'van-loading': true,
        'van-pagination': true,
      },
    },
  })

describe('RecordList 操作按钮', () => {
  it('待审核订单显示资金号与删除按钮', () => {
    const wrapper = mountList('pending')
    expect(wrapper.text()).toContain('提交资金号')
    expect(wrapper.text()).toContain('删除')
  })

  it.each<Order['status']>(['approved', 'pending_payment', 'settled', 'rejected'])(
    '%s 状态不显示必然失败的操作按钮',
    (status) => {
      const wrapper = mountList(status)
      expect(wrapper.text()).not.toContain('提交资金号')
      expect(wrapper.text()).not.toContain('删除')
      expect(wrapper.text()).toContain('仅待审核订单支持操作')
    }
  )
})

describe('RecordList 预付信息', () => {
  const paidCommission: Order['commission'] = {
    prepayRatio: 30,
    prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'paid' },
    tail: null,
    settled: false,
  }

  it('展示下单快照比例与已打款金额', () => {
    const wrapper = mountList('approved', { commission: paidCommission })
    const block = wrapper.find('.record-prepay')

    expect(block.exists()).toBe(true)
    expect(block.text()).toContain('预付比例 30%')
    expect(block.text()).toContain('已预付')
    expect(block.text()).toContain('¥30.00')
    expect(wrapper.find('.record-prepay__item--paid').exists()).toBe(true)
  })

  it('比例带小数时与产品卡片口径一致（去掉末尾 0）', () => {
    const wrapper = mountList('approved', {
      commission: { ...paidCommission!, prepayRatio: 33.33 },
    })

    expect(wrapper.find('.record-prepay').text()).toContain('预付比例 33.33%')
  })

  it('已生成未打款时显示「预付待打款」，不显示成已预付', () => {
    const wrapper = mountList('approved', {
      commission: {
        ...paidCommission!,
        prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'pending' },
      },
    })
    const block = wrapper.find('.record-prepay')

    expect(block.text()).toContain('预付待打款')
    expect(block.text()).toContain('¥30.00')
    expect(block.text()).not.toContain('已预付')
    expect(wrapper.find('.record-prepay__item--pending').exists()).toBe(true)
  })

  it.each([null, 0])('比例为 %s 时不渲染比例字段', (ratio) => {
    const wrapper = mountList('approved', {
      commission: { ...paidCommission!, prepayRatio: ratio, prepay: null },
    })

    expect(wrapper.find('.record-prepay').exists()).toBe(false)
  })

  it('预付已取消/冲正时不展示金额，仅保留比例', () => {
    const wrapper = mountList('approved', {
      commission: {
        ...paidCommission!,
        prepay: { settlementId: 'cs_1', amountCents: 3000, status: 'canceled' },
      },
    })
    const block = wrapper.find('.record-prepay')

    expect(block.text()).toContain('预付比例 30%')
    expect(block.text()).not.toContain('已预付')
    expect(block.text()).not.toContain('¥30.00')
  })

  it('无佣金摘要时不渲染任何预付内容', () => {
    const wrapper = mountList('approved')

    expect(wrapper.find('.record-prepay').exists()).toBe(false)
  })
})

describe('RecordList 员工价格脱敏', () => {
  it('priceMasked 时不渲染金额与资金号，保留做单基础信息', () => {
    const wrapper = mountList('pending', {
      priceMasked: true,
      fundAccount: 'FUND-001',
      commission: undefined,
      productPrice: undefined as unknown as number,
    })

    expect(wrapper.text()).toContain('测试产品')
    expect(wrapper.text()).not.toContain('¥100.00')
    expect(wrapper.text()).not.toContain('FUND-001')
    expect(wrapper.find('.record-price').exists()).toBe(false)
    expect(wrapper.find('.record-prepay').exists()).toBe(false)
  })
})
