/**
 * 佣金页检索区回归：结算状态胶囊行已收进筛选面板，
 * 吸顶区只保留「搜索框 + 筛选按钮」，条件通过摘要行/角标表达。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import CommissionView from '../CommissionView.vue'
import { get } from '@promo/shared/utils/request'

enableAutoUnmount(afterEach)

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)

const PassthroughStub = defineComponent({
  template: '<div><slot /></div>',
})

const VanSearchStub = defineComponent({
  name: 'VanSearch',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:model-value', 'search'],
  template: '<div class="search-stub" />',
})

const CommissionFilterSheetStub = defineComponent({
  name: 'CommissionFilterSheet',
  props: {
    show: { type: Boolean, default: false },
    status: { type: String, default: 'all' },
    startDate: { type: String, default: '' },
    endDate: { type: String, default: '' },
    submitted: { type: String, default: 'all' },
  },
  emits: ['update:show', 'apply', 'clear'],
  template: '<div class="filter-sheet-stub" />',
})

const mountView = async () => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/orders/stats') {
      return Promise.resolve({ code: 0, message: 'ok', data: {} })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
  })

  const wrapper = mount(CommissionView, {
    global: {
      stubs: {
        OverviewCard: true,
        RecordList: true,
        RecycleBinSheet: true,
        MergedOrdersSheet: true,
        CommissionFilterSheet: CommissionFilterSheetStub,
        'van-pull-refresh': PassthroughStub,
        'van-search': VanSearchStub,
        'van-icon': true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

const orderCallCount = () => mockGet.mock.calls.filter(([url]) => url === '/orders').length
const lastOrderParams = () => {
  const calls = mockGet.mock.calls.filter(([url]) => url === '/orders')
  return calls[calls.length - 1]?.[1] as Record<string, unknown>
}
const sheet = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
  wrapper.findComponent({ name: 'CommissionFilterSheet' })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_1' }))
})

describe('佣金页检索区结构', () => {
  it('只保留搜索框 + 筛选按钮，不再渲染结算状态胶囊行', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.search-row').exists()).toBe(true)
    expect(wrapper.find('.filter-trigger').exists()).toBe(true)
    // CategoryList（胶囊行）已从页面移除
    expect(wrapper.find('.category-scroll').exists()).toBe(false)
    expect(wrapper.find('.category-list').exists()).toBe(false)
    expect(wrapper.find('.category-item').exists()).toBe(false)
    // 无条件时不显示摘要行与角标
    expect(wrapper.find('.active-filter-row').exists()).toBe(false)
    expect(wrapper.find('.filter-trigger__badge').exists()).toBe(false)
    expect(wrapper.find('.commission-page').classes()).not.toContain('has-active-filter')
  })

  it('筛选面板默认回显「全部」结算状态', async () => {
    const wrapper = await mountView()

    expect(sheet(wrapper).props('status')).toBe('all')
  })
})

describe('筛选面板设置结算状态', () => {
  it('通过面板已发放后，摘要、角标与吸顶占位同步生效，且只发一次请求', async () => {
    const wrapper = await mountView()
    const before = orderCallCount()

    sheet(wrapper).vm.$emit('apply', {
      status: 'settled',
      startDate: '',
      endDate: '',
      submitted: 'all',
    })
    await flushPromises()

    expect(orderCallCount()).toBe(before + 1)
    expect(lastOrderParams()).toMatchObject({ page: 1, status: 'settled' })
    expect(wrapper.find('.active-filter-row').text()).toContain('结算状态 已发放')
    expect(wrapper.find('.filter-trigger__badge').text()).toBe('1')
    // 摘要行展开后吸顶区更高：has-active-filter 驱动列表 scroll-margin-top
    expect(wrapper.find('.commission-page').classes()).toContain('has-active-filter')
    expect(sheet(wrapper).props('status')).toBe('settled')
  })

  it('状态 + 日期 + 交单状态组合时摘要与角标按三个条件展示', async () => {
    const wrapper = await mountView()

    sheet(wrapper).vm.$emit('apply', {
      status: 'pending_payment',
      startDate: '2026-12-01',
      endDate: '2026-12-18',
      submitted: 'submitted',
    })
    await flushPromises()

    const summary = wrapper.find('.active-filter-row').text()
    expect(summary).toContain('结算状态 待发放')
    expect(summary).toContain('做单日期 2026-12-01 至 2026-12-18')
    expect(summary).toContain('已交单')
    expect(wrapper.find('.filter-trigger__badge').text()).toBe('3')
  })

  it('面板选回「全部」后条件摘要与角标消失', async () => {
    const wrapper = await mountView()

    sheet(wrapper).vm.$emit('apply', {
      status: 'settled',
      startDate: '',
      endDate: '',
      submitted: 'all',
    })
    await flushPromises()
    expect(wrapper.find('.active-filter-row').exists()).toBe(true)

    sheet(wrapper).vm.$emit('apply', {
      status: 'all',
      startDate: '',
      endDate: '',
      submitted: 'all',
    })
    await flushPromises()

    expect(wrapper.find('.active-filter-row').exists()).toBe(false)
    expect(wrapper.find('.filter-trigger__badge').exists()).toBe(false)
    expect(wrapper.find('.commission-page').classes()).not.toContain('has-active-filter')
    expect(lastOrderParams()).not.toHaveProperty('status')
  })
})

describe('一键清空', () => {
  it('摘要行「清空」一并复位结算状态并回到第 1 页', async () => {
    const wrapper = await mountView()

    sheet(wrapper).vm.$emit('apply', {
      status: 'rejected',
      startDate: '2026-12-01',
      endDate: '2026-12-18',
      submitted: 'unsubmitted',
    })
    await flushPromises()

    await wrapper.find('.active-filter-clear').trigger('click')
    await flushPromises()

    expect(wrapper.find('.active-filter-row').exists()).toBe(false)
    expect(wrapper.find('.filter-trigger__badge').exists()).toBe(false)
    expect(sheet(wrapper).props('status')).toBe('all')
    expect(lastOrderParams()).toEqual({ page: 1, pageSize: 10, userId: 'u_1' })
  })
})
