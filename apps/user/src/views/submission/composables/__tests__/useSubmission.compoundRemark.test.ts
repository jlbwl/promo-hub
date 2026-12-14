/**
 * 复合码交单交互：备注面板只保存备注 / 排除，交单统一由「一键交单」触发。
 * - 保存备注：已填写的落库，未填写的自动排除，不发起交单
 * - 去交单群交单：清单内全部复合码订单排除，不发起交单
 * - 一键交单：复合码都已带备注才直接进入原有二次确认并提交
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, post, put } from '@promo/shared/utils/request'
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

const mockGet = vi.mocked(get)
const mockPost = vi.mocked(post)
const mockPut = vi.mocked(put)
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
  remark: '',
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
  mockPut.mockResolvedValue({
    code: 0,
    message: '备注已保存',
    data: { orderId: '', remark: '' },
  })
  mockConfirm.mockResolvedValue(undefined as never)
})

describe('useSubmission 复合码备注与交单解耦', () => {
  it('复合码订单未保存备注时，一键交单先打开备注面板，不直接提交', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(true)
    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('保存备注：已填写的落库、未填写的自动排除，且不发起交单', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', isCompoundCode: true, optionLabel: '任务B' }),
    ]
    const api = await mountSubmission()

    await api.submitAll()
    api.compoundRemarks.o_1 = ' 子任务A '
    api.compoundRemarks.o_2 = '   '
    await api.saveCompoundRemarks()
    await flushPromises()

    expect(mockPut).toHaveBeenCalledTimes(1)
    expect(mockPut).toHaveBeenCalledWith('/user/orders/o_1/remark', { remark: '子任务A' })
    expect(api.excludedIds.value).toEqual(['o_2'])
    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('已保存 1 单备注，1 单未填备注已排除')
  })

  it('保存备注时全部未填写：不调保存接口，全部复合码订单排除', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', isCompoundCode: true, optionLabel: '任务B' }),
    ]
    const api = await mountSubmission()

    await api.submitAll()
    await api.saveCompoundRemarks()
    await flushPromises()

    expect(mockPut).not.toHaveBeenCalled()
    expect(api.excludedIds.value).toEqual(['o_1', 'o_2'])
    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('2 单未填备注已排除，可前往交单群完成交单')
  })

  it('保存备注失败时保持面板打开且不排除订单', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true })]
    const api = await mountSubmission()

    await api.submitAll()
    api.compoundRemarks.o_1 = '子任务A'
    mockPut.mockResolvedValueOnce({ code: 1, message: '保存失败', data: null })
    await api.saveCompoundRemarks()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(true)
    expect(api.excludedIds.value).toEqual([])
    expect(mockToast).toHaveBeenCalledWith('保存失败')
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('去交单群交单：清单内全部复合码订单排除，不发起交单', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', isCompoundCode: true, optionLabel: '任务B' }),
    ]
    const api = await mountSubmission()

    await api.submitAll()
    api.goToGroupSubmission()

    expect(api.excludedIds.value).toEqual(['o_1', 'o_2'])
    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockPut).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith('已排除 2 单复合码订单，请前往交单群完成交单')
  })

  it('复合码订单已带备注时，一键交单直接二次确认并携带备注提交', async () => {
    orders = [makeOrder({ id: 'o_1', isCompoundCode: true, remark: ' 子任务A ' })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockConfirm).toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', {
      excludeIds: [],
      remarks: { o_1: '子任务A' },
    })
  })

  it('已被排除的复合码订单不会进入本次提交', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', productName: '普通产品' }),
    ]
    const api = await mountSubmission()

    api.toggleExclude('o_1')
    await api.submitAll()
    await flushPromises()

    expect(api.remarkDialogVisible.value).toBe(false)
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', { excludeIds: ['o_1'] })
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
