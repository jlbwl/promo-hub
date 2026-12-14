/**
 * 交单中心分组：待交单 / 待收单取消分页，全量加载后按客户（默认）或产品分组；
 * 切换分组不重新拉取，勾选、排除、展开状态保留；已收单保留分页 + 服务端关键词搜索。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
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

const makeOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o_1',
  productId: 'p_1',
  userId: 'u_1',
  productName: '产品A',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000001',
  productPrice: 100,
  status: 'pending',
  createdAt: '2026-12-14 10:00:00',
  submittedAt: '',
  isCompoundCode: false,
  remark: '',
  ...overrides,
})

const unsubmittedOrders = [
  makeOrder({ id: 'o_3', userName: '李四', userPhone: '13900000002', createdAt: '2026-12-14 12:00:00' }),
  makeOrder({ id: 'o_1', userName: '张三', userPhone: '13800000001', createdAt: '2026-12-14 09:00:00' }),
  makeOrder({
    id: 'o_2',
    userName: '张三',
    userPhone: '13800000001',
    productName: '产品B',
    optionLabel: '',
    createdAt: '2026-12-14 08:00:00',
  }),
]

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

const mockOrders = (list: unknown[], total = list.length) => {
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: list.length, pendingReceipt: 0, received: 0 },
      })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list, total } })
  })
}

const ordersCalls = () => mockGet.mock.calls.filter(([url]) => url === '/orders')
const lastOrdersParams = () => {
  const calls = ordersCalls()
  return (calls[calls.length - 1]?.[1] || {}) as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useSubmission 分组', () => {
  it('默认按姓名+手机号分客户组，组内按做单时间升序', async () => {
    mockOrders(unsubmittedOrders)
    const api = await mountSubmission()

    expect(api.groupBy.value).toBe('customer')
    expect(api.unsubmittedGroups.value.map((group) => group.title).sort()).toEqual(
      ['张三', '李四'].sort()
    )
    const zhang = api.unsubmittedGroups.value.find((group) => group.title === '张三')
    expect(zhang?.phone).toBe('13800000001')
    expect(zhang?.orders.map((order) => order.id)).toEqual(['o_2', 'o_1'])
  })

  it('切换产品分组后按产品聚合，组内按选项+做单时间排序，且不重新拉取', async () => {
    mockOrders(unsubmittedOrders)
    const api = await mountSubmission()
    const callsBefore = ordersCalls().length

    api.setGroupBy('product')

    expect(api.groupBy.value).toBe('product')
    expect(api.unsubmittedGroups.value.map((group) => group.title)).toEqual(['产品A', '产品B'])
    expect(api.unsubmittedGroups.value[0].orders.map((order) => order.id)).toEqual(['o_1', 'o_3'])
    expect(ordersCalls().length).toBe(callsBefore)
  })

  it('切换分组后保留已排除状态，切回维度时保留各维度展开状态', async () => {
    mockOrders(unsubmittedOrders)
    const api = await mountSubmission()

    api.toggleExclude('o_2')
    api.toggleGroupExpand('unsubmitted', api.unsubmittedGroups.value[0].key)
    expect(api.isGroupExpanded('unsubmitted', api.unsubmittedGroups.value[0].key)).toBe(true)

    api.setGroupBy('product')
    expect(api.isExcluded('o_2')).toBe(true)
    // 产品维度的展开状态独立，不会误用客户维度的展开标记
    expect(api.isGroupExpanded('unsubmitted', api.unsubmittedGroups.value[0].key)).toBe(false)

    api.toggleGroupExpand('unsubmitted', api.unsubmittedGroups.value[0].key)
    api.setGroupBy('customer')
    expect(api.isGroupExpanded('unsubmitted', api.unsubmittedGroups.value[0].key)).toBe(true)
    expect(api.isExcluded('o_2')).toBe(true)
  })

  it('待收单改为全量分页拉取并分组，组内按交单时间升序', async () => {
    mockOrders([
      makeOrder({ id: 'p_2', userName: '张三', userPhone: '138', submittedAt: '2026-12-14 12:00:00' }),
      makeOrder({ id: 'p_1', userName: '张三', userPhone: '138', submittedAt: '2026-12-14 09:00:00' }),
    ])
    const api = await mountSubmission()

    api.selectTab('pendingReceipt')
    await flushPromises()

    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, pageSize: 100, submitted: 1, received: 0 })
    )
    expect(api.pendingReceiptGroups.value).toHaveLength(1)
    expect(api.pendingReceiptGroups.value[0].orders.map((order) => order.id)).toEqual([
      'p_1',
      'p_2',
    ])
  })

  it('已收单搜索防抖后带 keyword 回第 1 页，走服务端全量检索', async () => {
    vi.useFakeTimers()
    mockOrders([])
    const api = await mountSubmission()

    api.selectTab('received')
    await flushPromises()

    api.setReceivedKeyword('1380000')
    await vi.advanceTimersByTimeAsync(299)
    expect(lastOrdersParams()).not.toHaveProperty('keyword')

    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()

    expect(api.receivedKeyword.value).toBe('1380000')
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ received: 1, page: 1, keyword: '1380000' })
    )
  })
})
