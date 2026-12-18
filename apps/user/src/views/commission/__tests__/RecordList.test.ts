/**
 * RecordList 展示回归测试：佣金页移除左滑操作后，
 * 卡片只保留数据展示，不再出现资金号/删除等操作入口。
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

const VanButtonStub = defineComponent({
  props: { text: { type: String, default: '' }, disabled: { type: Boolean, default: false } },
  setup(props, { slots }) {
    return () =>
      h('button', { disabled: props.disabled }, slots.default?.() ?? props.text)
  },
})

const VanTagStub = defineComponent({
  setup(_, { slots }) {
    return () => h('span', slots.default?.())
  },
})

const VanEmptyStub = defineComponent({
  props: { description: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('div', { class: 'empty-stub' }, [props.description, slots.default?.()])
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
        'van-button': VanButtonStub,
        'van-tag': VanTagStub,
        'van-empty': VanEmptyStub,
        'van-loading': true,
        'van-pagination': true,
      },
    },
  })

describe('RecordList 操作入口', () => {
  it('待审核订单不再渲染左滑操作按钮', () => {
    const wrapper = mountList('pending')
    expect(wrapper.text()).not.toContain('提交资金号')
    expect(wrapper.text()).not.toContain('删除')
    expect(wrapper.find('.swipe-actions').exists()).toBe(false)
  })

  it('非待审核状态只展示记录本身，不出现操作提示文案', () => {
    const wrapper = mountList('approved')
    expect(wrapper.text()).not.toContain('仅待审核订单支持操作')
    expect(wrapper.find('.record-card').exists()).toBe(true)
  })
})

describe('RecordList 空态', () => {
  const mountEmpty = (filtered?: boolean) =>
    mount(RecordList, {
      props: {
        records: [],
        loading: false,
        page: 1,
        total: 0,
        pageSize: 10,
        ...(filtered === undefined ? {} : { filtered }),
      },
      global: {
        stubs: {
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-empty': VanEmptyStub,
          'van-loading': true,
          'van-pagination': true,
        },
      },
    })

  it('无检索条件时沿用「暂无做单记录」文案', () => {
    const wrapper = mountEmpty()

    expect(wrapper.text()).toContain('暂无做单记录')
    expect(wrapper.text()).not.toContain('清空筛选')
  })

  it('有检索条件且无结果时提示无匹配，并给出清空入口', async () => {
    const wrapper = mountEmpty(true)
    const clearButton = wrapper.findAll('button').find((item) => item.text() === '清空筛选')

    expect(wrapper.text()).toContain('没有找到符合条件的记录')
    expect(clearButton).toBeDefined()
    await clearButton!.trigger('click')
    expect(wrapper.emitted('clear-filters')).toHaveLength(1)
  })
})

describe('RecordList 检索结果条数', () => {
  const mountSummary = (
    overrides: Partial<{
      records: Order[]
      loading: boolean
      error: boolean
      total: number
      filtered: boolean
    }> = {},
  ) =>
    mount(RecordList, {
      props: {
        records: [createOrder('approved')],
        loading: false,
        page: 1,
        total: 1,
        pageSize: 10,
        ...overrides,
      },
      global: {
        stubs: {
          'van-button': VanButtonStub,
          'van-tag': VanTagStub,
          'van-empty': VanEmptyStub,
          'van-loading': true,
          'van-pagination': true,
        },
      },
    })

  it('有检索条件时展示服务端 total，而不是当前页条数', () => {
    const wrapper = mountSummary({ filtered: true, total: 12 })
    const summary = wrapper.find('.record-summary')

    expect(summary.exists()).toBe(true)
    expect(summary.text()).toBe('共筛选出 12 条数据')
    expect(summary.attributes('role')).toBe('status')
    // 当前页只有 1 条，不能显示成 1
    expect(summary.text()).not.toContain('1 条数据')
  })

  it('无检索条件时不展示结果条数', () => {
    const wrapper = mountSummary({ filtered: false, total: 12 })

    expect(wrapper.find('.record-summary').exists()).toBe(false)
  })

  it('加载中不展示，避免旧条数与加载态并存', () => {
    const wrapper = mountSummary({ filtered: true, total: 12, loading: true })

    expect(wrapper.find('.record-summary').exists()).toBe(false)
  })

  it('加载失败时不展示', () => {
    const wrapper = mountSummary({ filtered: true, total: 12, error: true })

    expect(wrapper.find('.record-summary').exists()).toBe(false)
  })

  it('有筛选但无结果时只保留空态文案，不出现「0 条数据」', () => {
    const wrapper = mountSummary({ filtered: true, total: 0, records: [] })

    expect(wrapper.find('.record-summary').exists()).toBe(false)
    expect(wrapper.text()).toContain('没有找到符合条件的记录')
    expect(wrapper.text()).not.toContain('0 条数据')
  })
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
