/**
 * RecycleBinSheet 永久删除按钮测试：可用性取自服务端判定，禁用必须给出原因
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import RecycleBinSheet from '../components/RecycleBinSheet.vue'
import type { Order } from '@promo/shared/types'

const VanActionSheetStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const VanSwipeCellStub = defineComponent({
  setup(_, { slots }) {
    return () => h('div', [slots.default?.(), h('div', { class: 'right-slot' }, slots.right?.())])
  },
})

const VanButtonStub = defineComponent({
  props: { text: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  emits: ['click'],
  setup(props, { emit }) {
    return () =>
      h('button', { disabled: props.disabled, onClick: () => emit('click') }, props.text)
  },
})

const VanTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', slots.default?.())
  },
})

const createOrder = (overrides: Partial<Order> = {}): Order => ({
  id: 'o_1',
  productId: 'p_1',
  productName: '测试产品',
  productPrice: 100,
  status: 'pending',
  canPurge: true,
  purgeBlockers: [],
  createdAt: '',
  updatedAt: '',
  deletedAt: '',
  ...overrides,
} as unknown as Order)

const mountSheet = (order: Order) =>
  mount(RecycleBinSheet, {
    props: {
      show: true,
      orders: [order],
    },
    global: {
      stubs: {
        'van-action-sheet': VanActionSheetStub,
        'van-swipe-cell': VanSwipeCellStub,
        'van-button': VanButtonStub,
        'van-tag': VanTagStub,
        'van-icon': true,
      },
    },
  })

const findPurgeButton = (wrapper: ReturnType<typeof mountSheet>) =>
  wrapper.findAll('button').find((btn) => btn.text().includes('删除'))

describe('RecycleBinSheet 永久删除', () => {
  it('服务端判定可删时按钮可用且无提示', () => {
    const wrapper = mountSheet(createOrder({ status: 'pending', canPurge: true }))
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('永久删除')
    expect(btn?.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).not.toContain('不可永久删除')
  })

  it('服务端下发原因时禁用按钮并展示原因', () => {
    const wrapper = mountSheet(
      createOrder({ status: 'rejected', canPurge: false, purgeBlockers: [{ label: '已审核驳回', count: 0 }] })
    )
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('不可删除')
    expect(btn?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('已审核驳回，不可永久删除')
  })

  it('判定缺失时按不可删处理', () => {
    const wrapper = mountSheet(createOrder({ canPurge: undefined, purgeBlockers: undefined }))
    const btn = findPurgeButton(wrapper)
    expect(btn?.text()).toBe('不可删除')
    expect(wrapper.text()).toContain('订单状态已变化，不可永久删除')
  })

  it('禁用状态点击不会触发 purge 事件', async () => {
    const wrapper = mountSheet(createOrder({ canPurge: false, purgeBlockers: [{ label: '已进入结算流程', count: 0 }] }))
    await findPurgeButton(wrapper)?.trigger('click')
    expect(wrapper.emitted('purge')).toBeUndefined()
  })

  it('关联数据类阻断在提示中带出条数', () => {
    const wrapper = mountSheet(createOrder({ canPurge: false, purgeBlockers: [{ label: '收单记录', count: 2 }] }))
    expect(wrapper.text()).toContain('收单记录 2 条，不可永久删除')
  })
})

describe('RecycleBinSheet 员工价格脱敏', () => {
  it('priceMasked 时不渲染金额与资金号，保留删除记录基础信息', () => {
    const order = createOrder({
      priceMasked: true,
      fundAccount: 'FUND-001',
    })
    const wrapper = mount(RecycleBinSheet, {
      props: { show: true, orders: [order] },
      global: {
        stubs: {
          'van-action-sheet': VanActionSheetStub,
          'van-swipe-cell': VanSwipeCellStub,
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-icon': true,
        },
      },
    })

    expect(wrapper.text()).toContain('测试产品')
    expect(wrapper.find('.deleted-price').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('FUND-001')
  })
})
