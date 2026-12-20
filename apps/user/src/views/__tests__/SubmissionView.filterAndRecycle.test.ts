/**
 * 交单中心工具行：
 * - 已收单：筛选入口（结算状态 / 交单状态，复用佣金页筛选面板）+ 日期区间筛选；
 * - 待交单：回收站入口（删除记录的查看 / 恢复 / 永久删除）；
 * - 应用筛选后按新条件重新拉取，摘要行展示并可一键清空。
 */
/* eslint-disable vue/one-component-per-file */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get, post } from '@promo/shared/utils/request'
import { resetSubmissionSummary } from '../../composables/useSubmissionSummary'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `<div>
    <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
    <button class="select-received" @click="$emit('select', 'received')">已收单</button>
  </div>`,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanEmptyStub = defineComponent({
  props: { description: { type: String, default: '' } },
  template: '<div class="empty-stub">{{ description }}</div>',
})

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
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        { disabled: props.disabled, onClick: () => emit('click') },
        slots.default?.() ?? props.text
      )
  },
})

/** 区间日历桩：分别模拟「自定义区间」与「单日」两种确认结果 */
const CalendarStub = defineComponent({
  name: 'VanCalendar',
  emits: ['confirm'],
  setup(_, { emit }) {
    return () =>
      h('div', { class: 'calendar-stub' }, [
        h(
          'button',
          {
            class: 'pick-range',
            onClick: () =>
              emit('confirm', [new Date('2026-12-01T00:00:00'), new Date('2026-12-05T00:00:00')]),
          },
          '区间'
        ),
        h(
          'button',
          {
            class: 'pick-single',
            onClick: () => emit('confirm', new Date('2026-12-05T00:00:00')),
          },
          '单日'
        ),
      ])
  },
})

const makeOrder = (id: string) => ({
  id,
  productId: 'p_1',
  userId: 'u_1',
  productName: '产品A',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000000',
  productPrice: 100,
  status: 'approved',
  createdAt: '2026-12-18 10:00:00',
  submittedAt: '2026-12-18 11:00:00',
  receivedAt: '2026-12-18 12:00:00',
})

const mountView = async (
  tab: 'unsubmitted' | 'received' = 'received',
  overrides: { list?: unknown[]; total?: number; days?: unknown[] } = {}
) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({ code: 0, message: 'ok', data: { unsubmitted: 0, pendingReceipt: 0, received: 1 } })
    }
    if (url === '/user/orders/deleted') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: [{ ...makeOrder('o_deleted'), status: 'rejected', canPurge: false, purgeBlockers: [] }],
      })
    }
    const days = overrides.days ?? [
      { date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder('o_1')], hasMore: false },
    ]
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: {
        list: overrides.list ?? [makeOrder('o_1')],
        total: overrides.total ?? 1,
        totalDays: days.length,
        days,
      },
    })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-popup': PassthroughStub,
        'van-action-sheet': VanActionSheetStub,
        'van-swipe-cell': VanSwipeCellStub,
        'van-button': VanButtonStub,
        'van-empty': VanEmptyStub,
        'van-calendar': CalendarStub,
        'van-icon': true,
        'van-search': true,
        'van-loading': true,
        'van-pagination': true,
        'van-tag': true,
        'van-field': true,
      },
    },
  })
  await flushPromises()
  if (tab === 'received') {
    await wrapper.find('.select-received').trigger('click')
    await flushPromises()
  }
  return wrapper
}

const buttonByText = (wrapper: Awaited<ReturnType<typeof mountView>>, text: string) => {
  const button = wrapper.findAll('button').find((item) => item.text() === text)
  if (!button) throw new Error(`未找到按钮：${text}`)
  return button
}

const lastOrderParams = (): Record<string, unknown> => {
  const calls = mockGet.mock.calls.filter(([url]) => url === '/orders')
  const [, params] = calls[calls.length - 1] || []
  return (params || {}) as Record<string, unknown>
}

// 模拟移动端/触屏：回收站保留左滑菜单，操作按钮在 #right 槽位内
const originalMatchMedia = window.matchMedia
const setMobilePointer = (): void => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  setMobilePointer()
  mockPost.mockResolvedValue({ code: 0, message: 'ok', data: null } as never)
})

afterEach(() => {
  window.matchMedia = originalMatchMedia
})

describe('已收单 · 筛选入口', () => {
  it('筛选按钮只在已收单出现，回收站不在已收单', async () => {
    const unsubmittedView = await mountView('unsubmitted')
    expect(unsubmittedView.find('.filter-trigger').exists()).toBe(false)

    const wrapper = await mountView('received')
    expect(wrapper.find('.search-inner .filter-trigger').exists()).toBe(true)
    expect(wrapper.find('.search-inner .recycle-trigger').exists()).toBe(false)
  })

  it('应用筛选后按新条件重新拉取，摘要行展示并支持一键清空', async () => {
    const wrapper = await mountView()

    await wrapper.find('.filter-trigger').trigger('click')
    await flushPromises()

    await buttonByText(wrapper, '已发放').trigger('click')
    await buttonByText(wrapper, '确定').trigger('click')
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({ received: 1, status: 'settled', page: 1 })
    )
    expect(lastOrderParams()).not.toHaveProperty('createdStartDate')
    // 摘要只体现面板条件，日期由上方日期入口承担
    expect(wrapper.find('.active-filter-row').text()).toContain('结算状态 已发放')
    expect(wrapper.find('.active-filter-row').text()).not.toContain('做单日期')

    await wrapper.find('.active-filter-clear').trigger('click')
    await flushPromises()

    expect(wrapper.find('.active-filter-row').exists()).toBe(false)
    expect(lastOrderParams()).not.toHaveProperty('status')
  })

  it('筛选无命中时给出「没有符合筛选条件的记录」，而不是「暂无已收单的订单」', async () => {
    const wrapper = await mountView('received', { list: [], total: 0, days: [] })
    expect(wrapper.find('.empty-stub').text()).toBe('暂无已收单的订单')

    await wrapper.find('.filter-trigger').trigger('click')
    await flushPromises()
    await buttonByText(wrapper, '已驳回').trigger('click')
    await buttonByText(wrapper, '确定').trigger('click')
    await flushPromises()

    expect(wrapper.find('.empty-stub').text()).toBe('没有符合筛选条件的记录')
  })
})

describe('日期筛选（唯一日期维度）', () => {
  it('自定义区间：日期入口展示起止，参数按收单日期区间下发', async () => {
    const wrapper = await mountView()
    expect(wrapper.find('.date-trigger-text').text()).toBe('全部日期')

    await wrapper.find('.date-trigger').trigger('click')
    await wrapper.find('.pick-range').trigger('click')
    await flushPromises()

    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-12-01 至 2026-12-05')
    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        received: 1,
        receivedStartDate: '2026-12-01',
        receivedEndDate: '2026-12-05',
      })
    )
  })

  it('单日选择：起止相同；「全部」清回全部日期', async () => {
    const wrapper = await mountView()

    await wrapper.find('.date-trigger').trigger('click')
    await wrapper.find('.pick-single').trigger('click')
    await flushPromises()

    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-12-05')
    expect(lastOrderParams()).toEqual(
      expect.objectContaining({ receivedStartDate: '2026-12-05', receivedEndDate: '2026-12-05' })
    )

    await buttonByText(wrapper, '全部').trigger('click')
    await flushPromises()

    expect(wrapper.find('.date-trigger-text').text()).toBe('全部日期')
    expect(lastOrderParams()).not.toHaveProperty('receivedStartDate')
  })
})

describe('待交单 · 回收站入口', () => {
  it('回收站入口在待交单，点击后拉取已删除订单并展示', async () => {
    const wrapper = await mountView('unsubmitted')
    expect(wrapper.findAll('.deleted-item')).toHaveLength(0)

    await wrapper.find('.recycle-trigger').trigger('click')
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith(
      '/user/orders/deleted',
      expect.objectContaining({ userId: expect.anything() })
    )
    const items = wrapper.findAll('.deleted-item')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('产品A')
  })

  it('恢复成功后移除该条并刷新待交单列表', async () => {
    const wrapper = await mountView('unsubmitted')
    await wrapper.find('.recycle-trigger').trigger('click')
    await flushPromises()

    const listCallsBefore = mockGet.mock.calls.filter(([url]) => url === '/orders').length
    await buttonByText(wrapper, '恢复').trigger('click')
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/user/orders/o_deleted/restore', expect.anything())
    expect(wrapper.findAll('.deleted-item')).toHaveLength(0)
    const listCallsAfter = mockGet.mock.calls.filter(([url]) => url === '/orders').length
    expect(listCallsAfter).toBeGreaterThan(listCallsBefore)
  })
})
