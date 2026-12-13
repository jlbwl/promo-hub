/**
 * 复合码交单校验：待交单里含复合码订单时必须逐条填写备注，
 * 未填写则拦截并提示去交单群；非复合码订单的批量交单流程保持不变。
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
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockConfirm = vi.mocked(showConfirmDialog)
const mockToast = vi.mocked(showToast)

const makeOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o_1',
  productId: 'p_1',
  userId: 'u_1',
  managerId: 'm_1',
  productName: '复合码产品',
  productPrice: 100,
  optionLabel: '任务A',
  status: 'pending',
  createdAt: '2026-12-14 10:00:00',
  isCompoundCode: false,
  ...overrides,
})

let orders: ReturnType<typeof makeOrder>[] = []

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
  orders = [makeOrder()]
  mockGet.mockImplementation((url: string) => {
    if (url === '/orders') {
      return Promise.resolve({ code: 0, message: 'ok', data: { list: orders, total: orders.length } })
    }
    return Promise.resolve({
      code: 0,
      message: 'ok',
      data: { unsubmitted: orders.length, pendingReceipt: 0, received: 0 },
    })
  })
  mockPost.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { submittedCount: 1, groups: [] },
  })
  mockConfirm.mockResolvedValue(undefined as never)
})

describe('useSubmission 复合码备注校验', () => {
  it('含复合码订单时先打开逐单备注弹窗，不直接提交', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    expect(api.compoundOrdersToRemark.value.map((order) => order.id)).toEqual(['o_1'])

    await api.submitAll()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(true)
    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('备注为空时拦截提交，并提示去交单群完成交单', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    await api.submitAll()
    api.compoundRemarks.o_1 = '   '
    await api.confirmCompoundRemarks()
    await flushPromises()

    expect(mockToast).toHaveBeenCalledWith('请为每个复合码产品填写备注，或前往交单群完成复合码产品交单')
    expect(api.remarkDialogVisible.value).toBe(true)
    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('逐单备注填写完整后按订单ID提交，备注随交单一起落到服务端', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', isCompoundCode: true, optionLabel: '任务B' }),
    ]
    const api = await mountSubmission()

    await api.submitAll()
    api.compoundRemarks.o_1 = ' 子任务A '
    api.compoundRemarks.o_2 = '子任务B'
    await api.confirmCompoundRemarks()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockConfirm).toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', {
      excludeIds: [],
      remarks: { o_1: '子任务A', o_2: '子任务B' },
    })
  })

  it('取消备注弹窗时不提交，并提示去交单群', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    await api.submitAll()
    api.cancelCompoundRemark()

    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockToast).toHaveBeenCalledWith('复合码产品请前往交单群完成交单')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('被排除的复合码订单不参与备注校验', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    api.toggleExclude('o_1')
    await flushPromises()

    expect(api.compoundOrdersToRemark.value).toHaveLength(0)
  })

  it('纯非复合码订单保持原有流程：直接二次确认并提交（不带 remarks）', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: false })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockConfirm).toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', { excludeIds: [] })
  })
})
