/**
 * 交单中心排序：默认姓名+手机号，可切换产品名称；
 * 三个页签共用同一排序，切换后重新拉取且保留已勾选/已排除状态。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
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

const mockGet = vi.mocked(get)

const pendingOrder = {
  id: 'o_1',
  productId: 'p_1',
  userId: 'u_1',
  productName: '产品A',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000000',
  productPrice: 100,
  status: 'pending',
  createdAt: '2026-12-14 10:00:00',
  isCompoundCode: false,
  remark: '',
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

const lastOrdersParams = () => {
  const calls = mockGet.mock.calls.filter(([url]) => url === '/orders')
  return (calls[calls.length - 1]?.[1] || {}) as Record<string, unknown>
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') {
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: { unsubmitted: 1, pendingReceipt: 0, received: 0 },
      })
    }
    if (url === '/orders') {
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [pendingOrder], total: 1 } })
    }
    return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
  })
})

describe('useSubmission 排序', () => {
  it('默认按姓名+手机号排序，待交单首次加载即下发 orderBy=customer', async () => {
    const api = await mountSubmission()

    expect(api.sortBy.value).toBe('customer')
    expect(lastOrdersParams()).toEqual(expect.objectContaining({ orderBy: 'customer' }))
  })

  it('切换产品名称后重新拉取，且保留已排除状态', async () => {
    const api = await mountSubmission()

    api.toggleExclude('o_1')
    mockGet.mockClear()
    api.setSortBy('product')
    await flushPromises()

    expect(api.sortBy.value).toBe('product')
    expect(api.excludedIds.value).toEqual(['o_1'])
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, status: 'pending', orderBy: 'product' }),
    )
  })

  it('重复选择当前排序不重复拉取', async () => {
    const api = await mountSubmission()

    mockGet.mockClear()
    api.setSortBy('customer')
    await flushPromises()

    expect(mockGet.mock.calls.filter(([url]) => url === '/orders')).toHaveLength(0)
  })

  it('待收单页签沿用同一排序并回到第 1 页', async () => {
    const api = await mountSubmission()

    api.selectTab('pendingReceipt')
    await flushPromises()
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, submitted: 1, received: 0, orderBy: 'customer' }),
    )

    mockGet.mockClear()
    api.setSortBy('product')
    await flushPromises()
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, submitted: 1, received: 0, orderBy: 'product' }),
    )
  })

  it('已收单页签同样按当前排序重新拉取', async () => {
    const api = await mountSubmission()

    api.selectTab('received')
    await flushPromises()
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, received: 1, orderBy: 'customer' }),
    )

    mockGet.mockClear()
    api.setSortBy('product')
    await flushPromises()
    expect(lastOrdersParams()).toEqual(
      expect.objectContaining({ page: 1, received: 1, orderBy: 'product' }),
    )
  })
})
