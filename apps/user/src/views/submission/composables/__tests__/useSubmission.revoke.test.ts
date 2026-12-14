/**
 * 交单中心「待收单 · 一键撤销」：
 * 整页批量撤销、部分不符合条件被跳过、重复点击幂等、无数据时不发请求。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, post } from '@promo/shared/utils/request'
import { showConfirmDialog, showToast } from 'vant'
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

vi.mock('../../exportOrders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../exportOrders')>()
  return { ...actual, exportSubmissionOrders: vi.fn() }
})

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockConfirm = vi.mocked(showConfirmDialog)
const mockToast = vi.mocked(showToast)

/** 待收单页签的两单：撤销范围就是当前整页数据 */
const pendingOrders = [
  {
    id: 'o_1',
    productId: 'p_1',
    userId: 'u_1',
    productName: '产品A',
    optionLabel: '',
    userName: '张三',
    userPhone: '13800000000',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 10:00:00',
    submitted: true,
    submittedAt: '2026-12-14 11:00:00',
  },
  {
    id: 'o_2',
    productId: 'p_1',
    userId: 'u_1',
    productName: '产品A',
    optionLabel: '',
    userName: '李四',
    userPhone: '13900000000',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 10:05:00',
    submitted: true,
    submittedAt: '2026-12-14 11:05:00',
  },
]

const summaryResponse = { code: 0, message: 'ok', data: { unsubmitted: 0, pendingReceipt: 2, received: 0 } }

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

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  mockConfirm.mockResolvedValue(undefined as never)
  mockGet.mockImplementation((url: string) => {
    if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
    return Promise.resolve({ code: 0, message: 'ok', data: { list: pendingOrders, total: 2 } })
  })
})

describe('useSubmission 一键撤销', () => {
  it('整页批量撤销：按当前页签全部订单一次性提交，确认框显示数量', async () => {
    mockPost.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { revoked: 2, skipped: 0, skippedReasons: [] },
    } as never)

    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()
    mockGet.mockClear()

    await api.revokeAllPendingReceipt()

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '一键撤销交单',
        message: expect.stringContaining('2 单'),
        confirmButtonText: '确认撤销',
      })
    )
    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(mockPost).toHaveBeenCalledWith('/user/orders/revoke', {
      orderIds: ['o_1', 'o_2'],
    })
    expect(mockToast).toHaveBeenCalledWith('已撤销 2 单')

    // 撤销后待收单 + 待交单 + 角标计数一起刷新
    const urls = mockGet.mock.calls.map((call) => call[0])
    expect(urls.filter((url) => url === '/orders')).toHaveLength(2)
    expect(urls).toContain('/user/orders/submission-summary')
  })

  it('部分不符合条件被跳过：提示成功数与跳过原因', async () => {
    mockPost.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        revoked: 1,
        skipped: 2,
        skippedReasons: [
          { reason: '已收单，不可撤销', count: 1, orderIds: ['o_2'] },
          { reason: '已进入结算流程', count: 1, orderIds: ['o_3'] },
        ],
      },
    } as never)

    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()

    await api.revokeAllPendingReceipt()

    expect(mockToast).toHaveBeenCalledWith(
      '已撤销 1 单，跳过 2 单（已收单，不可撤销 1 单、已进入结算流程 1 单）'
    )
  })

  it('取消确认不发请求', async () => {
    mockConfirm.mockRejectedValue(new Error('cancel') as never)

    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()

    await api.revokeAllPendingReceipt()

    expect(mockPost).not.toHaveBeenCalled()
  })

  it('重复点击幂等：撤销进行中再次点击不会重复请求', async () => {
    let finish!: (value: unknown) => void
    mockPost.mockReturnValue(new Promise((resolve) => { finish = resolve }) as never)

    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()

    const first = api.revokeAllPendingReceipt()
    await flushPromises()
    // 第一次请求还挂着时再点一次：直接被 revoking 拦住
    await api.revokeAllPendingReceipt()

    expect(mockConfirm).toHaveBeenCalledTimes(1)
    expect(mockPost).toHaveBeenCalledTimes(1)

    finish({ code: 0, message: 'ok', data: { revoked: 2, skipped: 0, skippedReasons: [] } })
    await first
    await flushPromises()
  })

  it('无数据时不弹确认、不发请求', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
    })

    const api = await mountSubmission()
    api.selectTab('pendingReceipt')
    await flushPromises()

    await api.revokeAllPendingReceipt()

    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('暂无可撤销的订单')
  })
})
