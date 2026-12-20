/**
 * 交单中心日历按天单量测试：
 * - 打开日历即按「页签 + 当前月份」请求服务端聚合，不再逐日拉明细；
 * - 有单日期在日期下方显示数字，0 单日期不显示；
 * - 日历滚动到新月份时按需补拉该月（按月窗口，避免一次统计全部历史）；
 * - 已收单按收单时间归日：点某天筛选列表时下发 receivedStartDate / receivedEndDate。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import SubmissionView from '../SubmissionView.vue'
import { get } from '@promo/shared/utils/request'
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

const pad2 = (value: number): string => String(value).padStart(2, '0')
const now = new Date()
const YEAR = now.getFullYear()
const MONTH = now.getMonth()
const monthStart = `${YEAR}-${pad2(MONTH + 1)}-01`
const monthEnd = `${YEAR}-${pad2(MONTH + 1)}-${pad2(new Date(YEAR, MONTH + 1, 0).getDate())}`
const day14 = `${YEAR}-${pad2(MONTH + 1)}-14`
const nextMonthStart = (() => {
  const date = new Date(YEAR, MONTH + 1, 1)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-01`
})()
const nextMonthEnd = (() => {
  const date = new Date(YEAR, MONTH + 1, 1)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  )}`
})()

const CategoryListStub = defineComponent({
  name: 'CategoryList',
  emits: ['select'],
  template: `
    <div>
      <button class="select-unsubmitted" @click="$emit('select', 'unsubmitted')">待交单</button>
      <button class="select-pending" @click="$emit('select', 'pendingReceipt')">待收单</button>
      <button class="select-received" @click="$emit('select', 'received')">已收单</button>
    </div>
  `,
})

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

// 日历替身：把 formatter 对「本月 14 日 / 15 日」的返回值渲染出来，
// 并提供翻月按钮模拟 van-calendar 的 month-show 事件
const VanCalendarStub = defineComponent({
  name: 'VanCalendar',
  props: {
    show: { type: Boolean, default: false },
    defaultDate: { type: [Date, Array], default: undefined },
    title: { type: String, default: '' },
    formatter: { type: Function, default: undefined },
  },
  emits: ['update:show', 'confirm', 'month-show'],
  setup(props, { emit }) {
    // 区间日历的 default-date 是 [起, 止]；未选日期时为 undefined，落在当月
    const baseDate = (): Date => {
      const value = Array.isArray(props.defaultDate)
        ? (props.defaultDate[0] as Date | undefined)
        : (props.defaultDate as Date | undefined)
      return value || new Date()
    }

    const bottomInfoOf = (day: number): string => {
      if (!props.formatter) return ''
      const date = new Date(baseDate().getFullYear(), baseDate().getMonth(), day)
      const formatted = props.formatter({ date, type: 'current', text: day }) as {
        bottomInfo?: string
      }
      return formatted.bottomInfo || ''
    }

    return {
      bottomInfoOf,
      emitNextMonth: (): void => {
        const base = baseDate()
        emit('month-show', { date: new Date(base.getFullYear(), base.getMonth() + 1, 1) })
      },
      confirm: (): void => {
        const base = baseDate()
        emit('confirm', new Date(base.getFullYear(), base.getMonth(), 5))
      },
    }
  },
  template: `
    <div v-if="show" class="calendar-stub">
      <span class="calendar-title">{{ title }}</span>
      <span class="calendar-day-14">{{ bottomInfoOf(14) }}</span>
      <span class="calendar-day-15">{{ bottomInfoOf(15) }}</span>
      <button class="calendar-next" @click="emitNextMonth">下月</button>
      <button class="calendar-confirm" @click="confirm">确定</button>
    </div>
  `,
})

const mountView = async () => {
  const wrapper = mount(SubmissionView, {
    global: {
      stubs: {
        UsageGuideButton: true,
        CategoryList: CategoryListStub,
        'van-pull-refresh': PassthroughStub,
        'van-popup': PassthroughStub,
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
  return wrapper
}

/** 默认 mock：列表为空，日历只在被调用时返回指定单量 */
const mockApi = (days: Array<{ date: string; count: number }> = []) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 0, pendingReceipt: 0, received: 0 },
      })
    }
    if (url === '/user/orders/submission-calendar') {
      return Promise.resolve({ code: 0, message: 'ok', data: { days } })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
  })
}

const calendarCalls = () =>
  mockGet.mock.calls.filter(([url]) => url === '/user/orders/submission-calendar')

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
})

describe('SubmissionView 日历按天单量', () => {
  it('待收单打开日历：按本月窗口请求单量，有单日期显示数字、0 单日期不显示', async () => {
    mockApi([{ date: day14, count: 3 }])
    const wrapper = await mountView()

    await wrapper.find('.select-pending').trigger('click')
    await flushPromises()
    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.calendar-title').text()).toBe('选择交单日期')
    const calls = calendarCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toEqual({ tab: 'pendingReceipt', start: monthStart, end: monthEnd })

    expect(wrapper.find('.calendar-day-14').text()).toBe('3')
    expect(wrapper.find('.calendar-day-15').text()).toBe('')
  })

  it('已收单打开日历：按收单时间口径请求，点某天筛选列表下发收单日期', async () => {
    mockApi([{ date: day14, count: 2 }])
    const wrapper = await mountView()

    await wrapper.find('.select-received').trigger('click')
    await flushPromises()
    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.calendar-title').text()).toBe('选择收单日期')
    expect(calendarCalls()[0][1]).toEqual({ tab: 'received', start: monthStart, end: monthEnd })
    expect(wrapper.find('.calendar-day-14').text()).toBe('2')

    mockGet.mockClear()
    await wrapper.find('.calendar-confirm').trigger('click')
    await flushPromises()

    expect(wrapper.find('.date-trigger-text').text()).toBe(`${YEAR}-${pad2(MONTH + 1)}-05`)
    const [, params] = mockGet.mock.calls.find(([url]) => url === '/orders') || []
    expect(params).toEqual(
      expect.objectContaining({
        received: 1,
        receivedStartDate: `${YEAR}-${pad2(MONTH + 1)}-05`,
        receivedEndDate: `${YEAR}-${pad2(MONTH + 1)}-05`,
      })
    )
    expect(params).not.toHaveProperty('submittedStartDate')
  })

  it('滚动到新月份时按月窗口补拉，不重复请求已加载月份', async () => {
    mockApi([{ date: day14, count: 1 }])
    const wrapper = await mountView()

    await wrapper.find('.select-received').trigger('click')
    await flushPromises()
    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    mockGet.mockClear()
    await wrapper.find('.calendar-next').trigger('click')
    await flushPromises()

    const calls = calendarCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0][1]).toEqual({ tab: 'received', start: nextMonthStart, end: nextMonthEnd })

    // 已加载过本月：再次回到本月不会重复请求
    mockGet.mockClear()
    await wrapper.find('.calendar-next').trigger('click')
    await flushPromises()
    expect(calendarCalls()).toHaveLength(0)
  })

  it('统计接口失败不影响日历与列表：不显示角标也不报错', async () => {
    mockApi()
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-calendar') {
        return Promise.reject(new Error('network down'))
      }
      if (url === '/user/orders/submission-summary') {
        return Promise.resolve({ code: 0, message: 'ok', data: { unsubmitted: 0, pendingReceipt: 0, received: 0 } })
      }
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
    })
    const wrapper = await mountView()

    await wrapper.find('.select-received').trigger('click')
    await flushPromises()
    await wrapper.find('.date-trigger').trigger('click')
    await flushPromises()

    expect(wrapper.find('.calendar-stub').exists()).toBe(true)
    expect(wrapper.find('.calendar-day-14').text()).toBe('')
  })
})
