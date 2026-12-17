/**
 * 交单中心日期筛选回归测试：
 * 左侧日期入口必须能打开日历。Calendar 内部自带弹出层（poppable 默认 true），
 * 如果外面再套 van-popup 且不传 poppable=false，日历会因自身 show=false 渲染为空。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get } from '@promo/shared/utils/request'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

const mockGet = vi.mocked(get)

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `
    <div>
      <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
      <button class="select-received" @click="$emit('select', 'received')">已收单</button>
    </div>
  `,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanPopupStub = defineComponent({
  name: 'VanPopup',
  props: { show: { type: Boolean, default: false } },
  emits: ['update:show'],
  template: '<div v-if="show" class="popup-stub"><slot /></div>',
})

const VanCalendarStub = defineComponent({
  name: 'VanCalendar',
  props: {
    show: { type: Boolean, default: false },
    defaultDate: { type: Object, default: undefined },
    minDate: { type: Object, default: undefined },
    maxDate: { type: Object, default: undefined },
    title: { type: String, default: '' },
    teleport: { type: String, default: '' },
  },
  emits: ['update:show', 'confirm'],
  setup(_, { emit }) {
    return {
      confirm: (): void => emit('confirm', new Date(2026, 11, 5)),
    }
  },
  template: `
    <div v-if="show" class="calendar-stub">
      <span class="calendar-title">{{ title }}</span>
      <button class="calendar-confirm" @click="confirm">确定</button>
    </div>
  `,
})

const mountSubmission = async () => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 0, pendingReceipt: 0, received: 0 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
  })

  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-popup': VanPopupStub,
        'van-calendar': VanCalendarStub,
        'van-icon': true,
        'van-button': true,
        'van-field': true,
        'van-tag': true,
        'van-empty': true,
        'van-loading': true,
        'van-pagination': true,
        'van-search': true,
      },
    },
  })
  await flushPromises()
  // 默认在「待交单」，切到「已收单」后才会出现日期筛选条
  await wrapper.find('.select-received').trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
})

describe('SubmissionView 日期筛选', () => {
  it('点击左侧日期入口能打开日历弹层', async () => {
    const wrapper = await mountSubmission()

    expect(wrapper.find('.date-trigger').exists()).toBe(true)
    expect(wrapper.find('.calendar-stub').exists()).toBe(false)

    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.calendar-stub').exists()).toBe(true)
    expect(wrapper.find('.calendar-title').text()).toBe('选择收单日期')
  })

  it('选择日期后按收单日期重新拉取列表并关闭日历', async () => {
    const wrapper = await mountSubmission()

    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    mockGet.mockClear()
    await wrapper.find('.calendar-confirm').trigger('click')
    await flushPromises()

    expect(wrapper.find('.calendar-stub').exists()).toBe(false)
    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-12-05')

    const calls = mockGet.mock.calls
    const [url, params] = calls[calls.length - 1] || []
    expect(url).toBe('/orders')
    expect(params).toEqual(
      expect.objectContaining({
        page: 1,
        // 已收单按天折叠：pageSize 语义是「每页天数」7 天，且显式按收单时间排序
        pageSize: 7,
        received: 1,
        groupBy: 'receivedDay',
        orderBy: 'receivedAt',
        receivedStartDate: '2026-12-05',
        receivedEndDate: '2026-12-05',
      }),
    )
  })

  it('待交单页签隐藏日期行与汇总栏，切回时恢复默认时间筛选', async () => {
    const wrapper = await mountSubmission() // 已切到「已收单」

    // 先选一个交单日期
    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()
    await wrapper.find('.calendar-confirm').trigger('click')
    await flushPromises()
    expect(wrapper.find('.date-trigger-text').text()).toBe('2026-12-05')

    // 切到「待交单」：日期行与汇总栏都隐藏，列表上移不留空白
    await wrapper.find('.select-unsubmitted').trigger('click')
    await flushPromises()
    expect(wrapper.find('.date-inner').exists()).toBe(false)
    expect(wrapper.find('.filter-summary').exists()).toBe(false)

    // 切回「已收单」：日期行与汇总栏恢复显示，时间筛选重置为默认「全部」
    mockGet.mockClear()
    await wrapper.find('.select-received').trigger('click')
    await flushPromises()
    expect(wrapper.find('.date-inner').exists()).toBe(true)
    expect(wrapper.find('.date-trigger-text').text()).toBe('全部日期')
    expect(wrapper.find('.filter-summary').exists()).toBe(true)
    expect(wrapper.find('.filter-summary').text()).toContain('暂无数据')

    // 重新拉取列表时不带日期参数
    const calls = mockGet.mock.calls.filter(([url]) => url === '/orders')
    const [, params] = calls[calls.length - 1] || []
    expect(params).toEqual(expect.objectContaining({ page: 1, received: 1 }))
    expect(params).not.toHaveProperty('submittedStartDate')
    expect(params).not.toHaveProperty('submittedEndDate')
    expect(params).not.toHaveProperty('receivedStartDate')
    expect(params).not.toHaveProperty('receivedEndDate')
  })
})
