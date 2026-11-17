import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { Order } from '@promo/shared/types'
import type { DailyOrderResult } from '../types'

const state = vi.hoisted(() => ({
  mobile: false,
  response: null as unknown,
  shouldFail: false,
}))

vi.mock('../../../composables/useIsMobile', () => ({
  useIsMobile: () => ({ isMobile: ref(state.mobile) }),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

import { get } from '@promo/shared/utils/request'
import DailyOrdersView from '../DailyOrdersView.vue'

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    id: 'o_1',
    productId: 'p_1',
    userId: 'u_1',
    managerId: 'm_1',
    productName: '产品A',
    productPrice: 100,
    status: 'approved',
    createdAt: '2026-11-17T01:00:00.000Z',
    userName: '张三',
    userPhone: '13800138000',
    ...overrides,
  }) as Order

const makeResult = (date = '2026-11-17'): DailyOrderResult => ({
  date,
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [
    {
      managerId: 'm_1',
      managerName: '经理甲',
      managerTeamName: '甲渠道',
      orderCount: 2,
      amount: 150,
      teams: [
        {
          teamName: '团队A',
          orderCount: 2,
          amount: 150,
          orders: [
            makeOrder(),
            makeOrder({
              id: 'o_2',
              productName: '产品B',
              productPrice: 50,
              status: 'rejected',
              userName: '李四',
              userPhone: '13900139000',
              createdAt: '2026-11-17T02:00:00.000Z',
            }),
          ],
        },
      ],
    },
  ],
  total: { orderCount: 2, amount: 150 },
})

const emptyResult = (date = '2026-11-17'): DailyOrderResult => ({
  date,
  timeField: 'createdAt',
  timeFieldLabel: '做单时间',
  groups: [],
  total: { orderCount: 0, amount: 0 },
})

const ElDatePickerStub = defineComponent({
  name: 'ElDatePicker',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue', 'change'],
  setup(props, { emit }) {
    return () =>
      h('input', {
        class: 'date-picker-stub',
        value: props.modelValue,
        onInput: (event: Event) => {
          const value = (event.target as HTMLInputElement).value
          emit('update:modelValue', value)
          emit('change', value)
        },
      })
  },
})

const ElButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: Boolean, loading: Boolean },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        { disabled: props.disabled, onClick: () => emit('click') },
        slots.default?.()
      )
  },
})

const ElEmptyStub = defineComponent({
  name: 'ElEmpty',
  props: { description: { type: String, default: '' } },
  setup(props) {
    return () => h('div', { class: 'el-empty-stub' }, props.description)
  },
})

const LoadFailedStub = defineComponent({
  name: 'LoadFailed',
  props: { message: String, retrying: Boolean },
  emits: ['retry'],
  setup(props) {
    return () => h('div', { class: 'load-failed-stub' }, props.message)
  },
})

const mountView = async () => {
  const wrapper = mount(DailyOrdersView, {
    global: {
      stubs: {
        ElDatePicker: ElDatePickerStub,
        ElButton: ElButtonStub,
        ElEmpty: ElEmptyStub,
        ElTag: defineComponent({ name: 'ElTag', setup: (_, { slots }) => () => h('span', slots.default?.()) }),
        ElIcon: defineComponent({ name: 'ElIcon', setup: (_, { slots }) => () => h('span', slots.default?.()) }),
        ElTable: defineComponent({
          name: 'ElTable',
          props: { data: { type: Array, default: () => [] } },
          setup: () => () => h('div', { class: 'el-table-stub' }),
        }),
        ElTableColumn: true,
        LoadFailed: LoadFailedStub,
      },
      directives: {
        loading: { mounted: () => undefined },
      },
    },
  })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  state.mobile = false
  state.response = makeResult()
  state.shouldFail = false

  vi.mocked(get).mockReset()
  vi.mocked(get).mockImplementation(async (_url: string, params?: object) => {
    if (state.shouldFail) throw new Error('network error')
    const date = String((params as { date?: string } | undefined)?.date || '2026-11-17')
    return { code: 0, data: state.response || makeResult(date) } as never
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('每日收单页面', () => {
  it('默认查询今天，切换日期后按新日期重新取数', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-17T02:00:00.000Z'))

    const wrapper = await mountView()
    expect(get).toHaveBeenCalledWith('/admin/daily-orders', { date: '2026-11-17' })

    state.response = makeResult('2026-11-10')
    await wrapper.find('.date-picker-stub').setValue('2026-11-10')
    await flushPromises()

    expect(get).toHaveBeenLastCalledWith('/admin/daily-orders', { date: '2026-11-10' })
    expect(wrapper.find('.summary-value').text()).toBe('2026-11-10')
    vi.useRealTimers()
  })

  it('渲染团队小计、经理小计与当日总计', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.summary-card').text()).toContain('2 单')
    expect(wrapper.find('.summary-card').text()).toContain('¥150.00')
    expect(wrapper.find('.manager-subtotal').text()).toContain('2 单')
    expect(wrapper.find('.manager-subtotal').text()).toContain('¥150.00')
    expect(wrapper.find('.team-subtotal').text()).toBe('小计 2 单 · ¥150.00')
    expect(wrapper.find('.el-table-stub').exists()).toBe(true)
  })

  it('无数据展示空态', async () => {
    state.response = emptyResult()
    const wrapper = await mountView()

    expect(wrapper.find('.el-empty-stub').text()).toBe('当日暂无做单数据')
    expect(wrapper.find('.export-btn').attributes('disabled')).toBeDefined()
  })

  it('移动端用可折叠分组与卡片，展开后展示团队小计与明细', async () => {
    state.mobile = true
    const wrapper = await mountView()

    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(wrapper.find('.collapse-header').exists()).toBe(true)
    expect(wrapper.findAll('.order-card')).toHaveLength(0)

    await wrapper.find('.collapse-header').trigger('click')
    await nextTick()

    expect(wrapper.find('.mobile-team-header').text()).toContain('团队：团队A')
    expect(wrapper.find('.mobile-team-header').text()).toContain('小计 2 单 · ¥150.00')
    expect(wrapper.findAll('.order-card')).toHaveLength(2)
  })

  it('接口失败展示失败态', async () => {
    state.shouldFail = true
    const wrapper = await mountView()

    expect(wrapper.find('.load-failed-stub').text()).toBe('每日收单数据加载失败')
  })
})
