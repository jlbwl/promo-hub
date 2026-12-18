/**
 * useCommission 单元测试：订单加载失败必须暴露错误态，而不是伪装成空列表
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showToast } from 'vant'
import { useCommission } from '../composables/useCommission'
import { exportCommissionOrders } from '../exportOrders'
import { get } from '@promo/shared/utils/request'
import type { Order } from '@promo/shared/types'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

vi.mock('../exportOrders', () => ({
  exportCommissionOrders: vi.fn(),
}))

type CommissionApi = ReturnType<typeof useCommission>

let api!: CommissionApi
const mountHost = () =>
  mount(
    defineComponent({
      setup() {
        api = useCommission()
        return () => h('div')
      },
    }),
  )

const order: Order = {
  id: 'o_1',
  productId: 'p_1',
  productName: '测试产品',
  productPrice: 100,
  status: 'pending',
  userName: '张三',
  userPhone: '13800138000',
  userId: 'u_1',
  createdAt: '',
  updatedAt: '',
} as unknown as Order

const mockGet = vi.mocked(get)
const mockExport = vi.mocked(exportCommissionOrders)

/** 订单列表请求（排除 /orders/stats） */
const orderCalls = () => mockGet.mock.calls.filter(([url]) => url === '/orders')
const lastOrderParams = () => {
  const calls = orderCalls()
  return calls[calls.length - 1]?.[1] as Record<string, unknown>
}

/** 统一 mock：统计接口返回空数据，订单列表按给定总数返回一条 */
const mockOrders = (total = 1, list: Order[] = [order]) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/orders/stats') {
      return Promise.resolve({ code: 0, message: 'ok', data: {} })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list, total } })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_info', JSON.stringify({ id: 'u_1' }))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('订单加载失败', () => {
  it('列表请求失败时标记错误态且不写入假数据', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/orders/stats') {
        return Promise.resolve({ code: 0, message: 'ok', data: {} })
      }
      return Promise.reject(new Error('network down'))
    })

    mountHost()
    await flushPromises()

    expect(api.loadError.value).toBe(true)
    expect(api.records.value).toEqual([])
  })

  it('重试成功后清除错误态并展示数据', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/orders/stats') {
        return Promise.resolve({ code: 0, message: 'ok', data: {} })
      }
      return Promise.reject(new Error('network down'))
    })

    mountHost()
    await flushPromises()
    expect(api.loadError.value).toBe(true)

    mockGet.mockImplementation((url: string) => {
      if (url === '/orders/stats') {
        return Promise.resolve({ code: 0, message: 'ok', data: {} })
      }
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [order], total: 1 } })
    })
    await api.retryLoad()

    expect(api.loadError.value).toBe(false)
    expect(api.records.value).toHaveLength(1)
  })
})

describe('数据分页', () => {
  it('按每页 10 条请求，翻页后整页替换', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/orders/stats') {
        return Promise.resolve({ code: 0, message: 'ok', data: {} })
      }
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [order], total: 11 } })
    })

    mountHost()
    await flushPromises()

    expect(mockGet).toHaveBeenCalledWith('/orders', expect.objectContaining({ page: 1, pageSize: 10 }))
    expect(api.total.value).toBe(11)

    await api.changePage(2)

    expect(mockGet).toHaveBeenCalledWith('/orders', expect.objectContaining({ page: 2, pageSize: 10 }))
    expect(api.page.value).toBe(2)
    expect(api.records.value).toHaveLength(1)
  })
})

describe('检索条件', () => {
  it('关键字防抖 300ms 后才请求，并回到第 1 页', async () => {
    vi.useFakeTimers()
    mockOrders(11)

    mountHost()
    await flushPromises()
    await api.changePage(2)
    expect(api.page.value).toBe(2)

    const before = orderCalls().length
    api.setKeyword('张三')
    await vi.advanceTimersByTimeAsync(299)
    expect(orderCalls().length).toBe(before)

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()

    expect(lastOrderParams()).toMatchObject({ page: 1, pageSize: 10, keyword: '张三' })
    expect(api.page.value).toBe(1)
  })

  it('做单日期范围与交单状态一次性下发，只发一次请求', async () => {
    mockOrders()

    mountHost()
    await flushPromises()
    const before = orderCalls().length

    api.applyFilters({
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'submitted',
    })
    await flushPromises()

    expect(orderCalls().length).toBe(before + 1)
    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        page: 1,
        pageSize: 10,
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: 1,
      })
    )
    expect(api.hasActiveFilters.value).toBe(true)
  })

  it('关键字 + 结算状态 + 做单日期 + 交单状态可组合', async () => {
    mockOrders()

    mountHost()
    await flushPromises()

    api.setKeyword('1380000')
    api.applyKeyword()
    api.applyFilters({
      status: 'settled',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'unsubmitted',
    })
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        page: 1,
        keyword: '1380000',
        status: 'settled',
        createdStartDate: '2026-12-01',
        createdEndDate: '2026-12-18',
        submitted: 0,
      })
    )
    expect(api.filterCount.value).toBe(3)
  })

  it('面板切换结算状态保留其余条件并回到第 1 页', async () => {
    mockOrders()

    mountHost()
    await flushPromises()

    api.setKeyword('张三')
    api.applyKeyword()
    api.applyFilters({ createdStartDate: '2026-12-01', createdEndDate: '2026-12-01' })
    await flushPromises()

    api.applyFilters({ status: 'rejected' })
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        page: 1,
        keyword: '张三',
        status: 'rejected',
        createdStartDate: '2026-12-01',
      })
    )
  })

  it('结算状态可选回「全部」，角标与参数同步复位', async () => {
    mockOrders()

    mountHost()
    await flushPromises()

    api.applyFilters({ status: 'settled' })
    await flushPromises()
    expect(lastOrderParams()).toMatchObject({ status: 'settled' })
    expect(api.filterCount.value).toBe(1)

    api.applyFilters({ status: 'all' })
    await flushPromises()
    expect(lastOrderParams()).not.toHaveProperty('status')
    expect(api.filterCount.value).toBe(0)
    expect(api.hasActiveFilters.value).toBe(false)
  })

  it('一键清空复位全部条件并重新查询第 1 页', async () => {
    mockOrders()

    mountHost()
    await flushPromises()

    api.setKeyword('张三')
    api.applyKeyword()
    api.applyFilters({
      status: 'settled',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'submitted',
    })
    await flushPromises()
    expect(api.hasActiveFilters.value).toBe(true)
    expect(api.filterCount.value).toBe(3)

    api.clearFilters()
    await flushPromises()

    const params = lastOrderParams()
    expect(params).toEqual({ page: 1, pageSize: 10, userId: 'u_1' })
    expect(api.activeTab.value).toBe('all')
    expect(api.keyword.value).toBe('')
    expect(api.createdStartDate.value).toBe('')
    expect(api.createdEndDate.value).toBe('')
    expect(api.submittedFilter.value).toBe('all')
    expect(api.hasActiveFilters.value).toBe(false)
  })

  it('条件组合后总数与分页以服务端返回为准', async () => {
    mockOrders(25)

    mountHost()
    await flushPromises()

    api.setKeyword('产品')
    api.applyKeyword()
    await flushPromises()

    expect(api.total.value).toBe(25)
    expect(api.pageCount.value).toBe(3)

    await api.changePage(3)
    expect(lastOrderParams()).toEqual(
      expect.objectContaining({ page: 3, keyword: '产品' })
    )
  })

  it('无匹配结果时列表为空且保留检索态', async () => {
    mockOrders(0, [])

    mountHost()
    await flushPromises()

    api.setKeyword('不存在')
    api.applyKeyword()
    await flushPromises()

    expect(api.records.value).toEqual([])
    expect(api.total.value).toBe(0)
    expect(api.page.value).toBe(1)
    expect(api.hasActiveFilters.value).toBe(true)
    expect(api.loadError.value).toBe(false)
  })
})

describe('检索结果导出', () => {
  it('按当前检索条件导出并提示条数', async () => {
    mockOrders()
    mockExport.mockResolvedValue({ count: 3, fileName: '佣金信息.xlsx' })

    mountHost()
    await flushPromises()

    api.setKeyword(' 张三 ')
    api.applyKeyword()
    api.applyFilters({
      status: 'approved',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'unsubmitted',
    })
    await flushPromises()

    await api.exportFilteredOrders()

    expect(mockExport).toHaveBeenCalledWith({
      keyword: ' 张三 ',
      status: 'approved',
      createdStartDate: '2026-12-01',
      createdEndDate: '2026-12-18',
      submitted: 'unsubmitted',
    })
    expect(showToast).toHaveBeenCalledWith('已导出 3 条记录')
    expect(api.exporting.value).toBe(false)
  })

  it('无结果时不触发下载，提示没有可导出记录', async () => {
    mockOrders()
    mockExport.mockResolvedValue({ count: 0, fileName: '' })

    mountHost()
    await flushPromises()

    await api.exportFilteredOrders()

    expect(showToast).toHaveBeenCalledWith('当前筛选下没有可导出的记录')
  })

  it('超限失败时透出明确提示并复位导出状态', async () => {
    mockOrders()
    mockExport.mockRejectedValue(
      new Error('导出数据量超过 10000 条，请按做单日期缩小范围后再试')
    )

    mountHost()
    await flushPromises()

    await api.exportFilteredOrders()

    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('导出数据量超过 10000 条')
    )
    expect(api.exporting.value).toBe(false)
  })
})
