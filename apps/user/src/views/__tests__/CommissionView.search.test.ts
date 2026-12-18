/**
 * 佣金页检索区回归：结算状态胶囊行已收进筛选面板，
 * 吸顶区只保留「搜索框 + 筛选按钮」，条件通过摘要行/角标表达。
 */
/* eslint-disable vue/one-component-per-file */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import CommissionView from '../CommissionView.vue'
import { get } from '@promo/shared/utils/request'
import { exportCommissionOrders } from '../commission/exportOrders'
import { showToast } from 'vant'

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

// 导出落盘与 Excel 组装由 exportOrders 自身用例覆盖，这里只关心按钮与筛选口径
vi.mock('../commission/exportOrders', () => ({
  exportCommissionOrders: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockExport = vi.mocked(exportCommissionOrders)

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

const ExportExcelButtonStub = defineComponent({
  name: 'ExportExcelButton',
  props: {
    loading: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['click'],
  template:
    '<button class="export-stub" :disabled="disabled" @click="$emit(\'click\')">{{ loading ? "导出中" : "导出 Excel" }}</button>',
})

const OverviewCardStub = defineComponent({
  name: 'OverviewCard',
  props: {
    overview: { type: Object, default: () => ({}) },
    activeStatus: { type: String, default: 'all' },
  },
  emits: ['open-recycle', 'select-status'],
  template: '<div class="overview-stub" />',
})

const RecordListStub = defineComponent({
  name: 'RecordList',
  props: {
    records: { type: Array, default: () => [] },
    loading: { type: Boolean, default: false },
    error: { type: Boolean, default: false },
    page: { type: Number, default: 1 },
    total: { type: Number, default: 0 },
    pageSize: { type: Number, default: 10 },
    filtered: { type: Boolean, default: false },
  },
  emits: ['page-change', 'retry', 'show-merged', 'clear-filters'],
  template: '<div class="record-list-stub" />',
})

const mountView = async (options: { total?: number } = {}) => {
  const total = options.total ?? 0
  mockGet.mockImplementation((url: string) => {
    if (url === '/orders/stats') {
      return Promise.resolve({ code: 0, message: 'ok', data: {} })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total } })
  })

  const wrapper = mount(CommissionView, {
    global: {
      stubs: {
        OverviewCard: OverviewCardStub,
        RecordList: RecordListStub,
        RecycleBinSheet: true,
        MergedOrdersSheet: true,
        CommissionFilterSheet: CommissionFilterSheetStub,
        ExportExcelButton: ExportExcelButtonStub,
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

const overviewCard = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
  wrapper.findComponent({ name: 'OverviewCard' })

const recordList = (wrapper: Awaited<ReturnType<typeof mountView>>) =>
  wrapper.findComponent({ name: 'RecordList' })

beforeEach(() => {
  vi.clearAllMocks()
  mockExport.mockReset()
  mockExport.mockResolvedValue({ count: 0, fileName: '' })
  localStorage.clear()
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_1' }))
})

describe('佣金页检索区结构', () => {
  it('只保留搜索框 + 导出 Excel + 筛选按钮，不再渲染结算状态胶囊行', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.search-row').exists()).toBe(true)
    expect(wrapper.find('.filter-trigger').exists()).toBe(true)
    // 导出按钮已从概览卡移到检索行，与筛选按钮同排
    const searchRow = wrapper.find('.search-row')
    expect(searchRow.findComponent({ name: 'ExportExcelButton' }).exists()).toBe(true)
    expect(searchRow.text()).toContain('导出 Excel')
    // CategoryList（胶囊行）已从页面移除
    expect(wrapper.find('.category-scroll').exists()).toBe(false)
    expect(wrapper.find('.category-list').exists()).toBe(false)
    expect(wrapper.find('.category-item').exists()).toBe(false)
    // 无条件时不显示摘要行与角标
    expect(wrapper.find('.active-filter-row').exists()).toBe(false)
    expect(wrapper.find('.filter-trigger__badge').exists()).toBe(false)
    expect(wrapper.find('.commission-page').classes()).not.toContain('has-active-filter')
  })

  it('搜索框占位文案为「搜索关键词」', async () => {
    const wrapper = await mountView()

    expect(wrapper.find('.search-stub').attributes('placeholder')).toBe('搜索关键词')
    expect(wrapper.text()).not.toContain('搜索姓名')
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

describe('检索行导出按钮', () => {
  it('点击后按当前筛选条件导出（含结算状态/日期/交单状态）', async () => {
    const wrapper = await mountView({ total: 8 })
    mockExport.mockResolvedValue({ count: 8, fileName: '佣金信息.xlsx' })

    sheet(wrapper).vm.$emit('apply', {
      status: 'settled',
      startDate: '2026-12-01',
      endDate: '2026-12-18',
      submitted: 'submitted',
    })
    await flushPromises()

    await wrapper.find('.export-stub').trigger('click')
    await flushPromises()

    expect(mockExport).toHaveBeenCalledTimes(1)
    expect(mockExport.mock.calls[0][0]).toEqual({
      keyword: '',
      status: 'settled',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'submitted',
    })
    expect(showToast).toHaveBeenCalledWith('已导出 8 条记录')
  })

  it('导出中按钮进入加载态并阻止重复触发', async () => {
    const wrapper = await mountView({ total: 3 })
    let resolveExport: ((value: { count: number; fileName: string }) => void) | undefined
    mockExport.mockImplementation(
      () => new Promise<{ count: number; fileName: string }>((resolve) => {
        resolveExport = resolve
      }),
    )

    const button = wrapper.findComponent({ name: 'ExportExcelButton' })
    await wrapper.find('.export-stub').trigger('click')
    await nextTick()

    expect(button.props('loading')).toBe(true)
    expect(wrapper.find('.export-stub').text()).toBe('导出中')

    // 加载中再次点击不会再发起导出
    await wrapper.find('.export-stub').trigger('click')
    expect(mockExport).toHaveBeenCalledTimes(1)

    resolveExport?.({ count: 3, fileName: '佣金信息.xlsx' })
    await flushPromises()
    expect(button.props('loading')).toBe(false)
  })

  it('当前筛选无结果时导出按钮禁用', async () => {
    const wrapper = await mountView()

    expect(wrapper.findComponent({ name: 'ExportExcelButton' }).props('disabled')).toBe(true)
  })
})

describe('概览统计项点击筛选', () => {
  it('点击「已发放」按结算状态筛选，摘要/角标/面板/概览高亮保持同步', async () => {
    const wrapper = await mountView()
    const before = orderCallCount()

    overviewCard(wrapper).vm.$emit('select-status', 'settled')
    await flushPromises()

    expect(orderCallCount()).toBe(before + 1)
    expect(lastOrderParams()).toMatchObject({ page: 1, status: 'settled' })
    expect(wrapper.find('.active-filter-row').text()).toContain('结算状态 已发放')
    expect(wrapper.find('.filter-trigger__badge').text()).toBe('1')
    expect(sheet(wrapper).props('status')).toBe('settled')
    // 概览卡拿到的选中态与筛选条件同源
    expect(overviewCard(wrapper).props('activeStatus')).toBe('settled')
    // 吸顶区仍只有一条检索条，摘要行展开由 has-active-filter 驱动
    expect(wrapper.findAll('.status-bar')).toHaveLength(1)
    expect(wrapper.find('.commission-page').classes()).toContain('has-active-filter')
  })

  it('取消已选统计项只复位结算状态，日期与交单状态保留', async () => {
    const wrapper = await mountView()

    sheet(wrapper).vm.$emit('apply', {
      status: 'settled',
      startDate: '2026-12-01',
      endDate: '2026-12-18',
      submitted: 'submitted',
    })
    await flushPromises()

    overviewCard(wrapper).vm.$emit('select-status', 'all')
    await flushPromises()

    expect(lastOrderParams()).toMatchObject({
      page: 1,
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 1,
    })
    expect(lastOrderParams()).not.toHaveProperty('status')
    const summary = wrapper.find('.active-filter-row').text()
    expect(summary).not.toContain('结算状态')
    expect(summary).toContain('做单日期')
    expect(summary).toContain('已交单')
    expect(sheet(wrapper).props('status')).toBe('all')
    expect(wrapper.find('.filter-trigger__badge').text()).toBe('2')
  })

  it('统计无数据时点击仍能筛选且不报错', async () => {
    const wrapper = await mountView()

    overviewCard(wrapper).vm.$emit('select-status', 'approved')
    await flushPromises()

    expect(lastOrderParams()).toMatchObject({ page: 1, status: 'approved' })
    expect(overviewCard(wrapper).props('activeStatus')).toBe('approved')
  })
})

describe('检索结果条数', () => {
  it('列表与导出共用服务端 total 与当前筛选条件', async () => {
    const wrapper = await mountView({ total: 12 })

    sheet(wrapper).vm.$emit('apply', {
      status: 'settled',
      startDate: '',
      endDate: '',
      submitted: 'all',
    })
    await flushPromises()

    expect(recordList(wrapper).props('total')).toBe(12)
    expect(recordList(wrapper).props('filtered')).toBe(true)

    mockExport.mockResolvedValue({ count: 12, fileName: '佣金信息.xlsx' })
    await wrapper.find('.export-stub').trigger('click')
    await flushPromises()

    expect(mockExport.mock.calls[0][0]).toMatchObject({ status: 'settled' })
    expect(showToast).toHaveBeenCalledWith('已导出 12 条记录')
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
