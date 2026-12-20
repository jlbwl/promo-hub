/**
 * 交单中心「已收单」筛选与回收站（能力来自原「佣金信息」页）：
 * - 日期只有一个维度：待收单=交单日期、已收单=收单日期，支持单日与自定义区间；
 * - 筛选面板只保留结算状态 / 交单状态，与佣金信息同一枚举口径，列表与导出一并下发；
 * - 切页签保留筛选条件，日期与搜索词仍按页面原有逻辑回到默认；
 * - 回收站复用 useOrderRecycleBin：打开时拉取已删除订单，恢复后刷新列表与角标。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, post } from '@promo/shared/utils/request'
import { useSubmission } from '../useSubmission'
import { resetSubmissionSummary } from '../../../../composables/useSubmissionSummary'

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

const makeOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o_1',
  productId: 'p_1',
  userId: 'u_1',
  productName: '产品A',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000001',
  productPrice: 100,
  status: 'approved',
  createdAt: '2026-12-18 10:00:00',
  submittedAt: '2026-12-18 11:00:00',
  receivedAt: '2026-12-18 12:00:00',
  ...overrides,
})

const summaryResponse = {
  code: 0,
  message: 'ok',
  data: { unsubmitted: 0, pendingReceipt: 0, received: 1 },
}

const receivedPage = {
  code: 0,
  message: 'ok',
  data: {
    list: [makeOrder()],
    total: 1,
    totalDays: 1,
    days: [{ date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder()], hasMore: false }],
  },
}

const mountSubmission = async (): Promise<ReturnType<typeof useSubmission>> => {
  let api!: ReturnType<typeof useSubmission>
  mount(
    defineComponent({
      setup() {
        api = useSubmission()
        return () => h('div')
      },
    }),
  )
  await flushPromises()
  return api
}

/** 取最近一次 /orders 请求参数 */
const lastOrderParams = (): Record<string, unknown> => {
  const calls = mockGet.mock.calls.filter(([url]) => url === '/orders')
  const [, params] = calls[calls.length - 1] || []
  return (params || {}) as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
    if (url === '/user/orders/deleted') {
      return Promise.resolve({ code: 0, message: 'ok', data: [makeOrder({ status: 'rejected' })] })
    }
    return Promise.resolve(receivedPage)
  })
  mockPost.mockResolvedValue({ code: 0, message: 'ok', data: null } as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('收单日期（唯一日期维度）', () => {
  it('单日切换：起止相同，只下发一个自然日', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.setSubmittedDate('2026-12-18')
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        received: 1,
        receivedStartDate: '2026-12-18',
        receivedEndDate: '2026-12-18',
      })
    )
    expect(api.dateRangeText.value).toBe('2026-12-18')
  })

  it('自定义区间：起止一起下发，文案展示「起 至 止」', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.setSubmittedRange('2026-12-01', '2026-12-18')
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        receivedStartDate: '2026-12-01',
        receivedEndDate: '2026-12-18',
      })
    )
    expect(api.dateRangeText.value).toBe('2026-12-01 至 2026-12-18')
  })

  it('起止颠倒自动交换；非法日期视为全部日期', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.setSubmittedRange('2026-12-18', '2026-12-01')
    await flushPromises()
    expect(lastOrderParams()).toEqual(
      expect.objectContaining({ receivedStartDate: '2026-12-01', receivedEndDate: '2026-12-18' })
    )

    api.setSubmittedRange('2026-13-40', '')
    await flushPromises()
    expect(lastOrderParams()).not.toHaveProperty('receivedStartDate')
    expect(lastOrderParams()).not.toHaveProperty('receivedEndDate')
    expect(api.dateRangeText.value).toBe('全部日期')
  })

  it('待收单沿用同一日期维度，按交单日期下发', async () => {
    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()

    api.setSubmittedRange('2026-12-01', '2026-12-05')
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        submitted: 1,
        received: 0,
        submittedStartDate: '2026-12-01',
        submittedEndDate: '2026-12-05',
      })
    )
  })
})

describe('已收单筛选（结算状态 / 交单状态）', () => {
  it('应用筛选后列表参数只带结算状态与交单状态，不再带做单日期', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.applyFilters({ status: 'settled', submitted: 'submitted' })
    await flushPromises()

    const params = lastOrderParams()
    expect(params).toEqual(
      expect.objectContaining({
        page: 1,
        pageSize: 7,
        received: 1,
        groupBy: 'receivedDay',
        orderBy: 'receivedAt',
        status: 'settled',
        submitted: 1,
      })
    )
    expect(params).not.toHaveProperty('createdStartDate')
    expect(params).not.toHaveProperty('createdEndDate')
    expect(api.hasActiveFilters.value).toBe(true)
    expect(api.filterCount.value).toBe(2)
    expect(api.filterText.value).toContain('结算状态 已发放')
    expect(api.filterText.value).toContain('已交单')
    expect(api.filterText.value).not.toContain('做单日期')
  })

  it('交单状态「未交单」下发 submitted=0，可与收单日期区间叠加', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()
    api.setSubmittedRange('2026-12-01', '2026-12-18')
    await flushPromises()

    api.applyFilters({ status: 'rejected', submitted: 'unsubmitted' })
    await flushPromises()

    expect(lastOrderParams()).toEqual(
      expect.objectContaining({
        status: 'rejected',
        submitted: 0,
        receivedStartDate: '2026-12-01',
        receivedEndDate: '2026-12-18',
      })
    )
  })

  it('清空筛选只复位面板条件，收单日期与搜索词保持不变', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()
    api.setSubmittedDate('2026-12-18')
    api.setReceivedKeyword('张三')
    await flushPromises()

    api.applyFilters({ status: 'rejected', submitted: 'all' })
    await flushPromises()

    api.clearFilters()
    await flushPromises()

    const params = lastOrderParams()
    expect(params).not.toHaveProperty('status')
    expect(params).not.toHaveProperty('submitted')
    // 收单日期与搜索词不受「清空」影响
    expect(params).toEqual(
      expect.objectContaining({
        receivedStartDate: '2026-12-18',
        receivedEndDate: '2026-12-18',
        keyword: '张三',
      })
    )
    expect(api.filterText.value).toBe('')
    expect(api.hasActiveFilters.value).toBe(false)
  })

  it('切换页签保留筛选条件，但日期与搜索词回到默认（页面原有逻辑）', async () => {
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.applyFilters({ status: 'settled', submitted: 'all' })
    api.setSubmittedRange('2026-12-01', '2026-12-18')
    api.setReceivedKeyword('张三')
    await flushPromises()

    api.selectTab('unsubmitted')
    await flushPromises()

    // 筛选条件保留（与佣金页一致）
    expect(api.filterCount.value).toBe(1)
    expect(api.filterText.value).toContain('结算状态 已发放')
    // 日期与搜索词仍按页面原有逻辑重置
    expect(api.dateRangeText.value).toBe('全部日期')
    expect(api.receivedKeyword.value).toBe('')

    api.selectTab('received')
    await flushPromises()

    const params = lastOrderParams()
    expect(params).toEqual(expect.objectContaining({ status: 'settled' }))
    expect(params).not.toHaveProperty('receivedStartDate')
    expect(params).not.toHaveProperty('keyword')
  })
})

describe('回收站（入口在待交单）', () => {
  it('打开回收站时拉取已删除订单并展示', async () => {
    const api = await mountSubmission()

    await api.openRecycleBin()

    expect(mockGet).toHaveBeenCalledWith('/user/orders/deleted', expect.objectContaining({ userId: expect.anything() }))
    expect(api.showRecycleBin.value).toBe(true)
    expect(api.deletedOrders.value.map((order) => order.id)).toEqual(['o_1'])
  })

  it('恢复成功后从回收站移除，并刷新当前页签列表与角标计数', async () => {
    const api = await mountSubmission()
    api.selectTab('unsubmitted')
    await flushPromises()
    await api.openRecycleBin()
    const listCallsBefore = mockGet.mock.calls.filter(([url]) => url === '/orders').length

    await api.handleRestore(api.deletedOrders.value[0] as never)
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/user/orders/o_1/restore', expect.objectContaining({ userId: expect.anything() }))
    expect(api.deletedOrders.value).toHaveLength(0)

    const listCallsAfter = mockGet.mock.calls.filter(([url]) => url === '/orders').length
    expect(listCallsAfter).toBeGreaterThan(listCallsBefore)
    expect(mockGet.mock.calls.some(([url]) => url === '/user/orders/submission-summary')).toBe(true)
  })
})
