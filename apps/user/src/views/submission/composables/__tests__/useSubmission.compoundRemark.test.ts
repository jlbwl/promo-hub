/**
 * 交单中心左滑操作与复合码券商备注：
 * - 复合码未填券商备注时不直接交单（提示由页面负责），填写后可正常提交；
 * - 券商备注走 orders.remark（与管理端每日收单备注共用），失败不污染本地数据；
 * - 去微信交单群：把未填备注的单批量排除，线下交单；
 * - 提交资金号 / 删除复用现有接口，成功后同步本地列表。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { del, get, post, put } from '@promo/shared/utils/request'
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
const mockDel = vi.mocked(del)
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
    })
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
    data: { orderId: 'o_1', remark: '子任务A' },
  })
  mockDel.mockResolvedValue({ code: 0, message: 'ok', data: null })
  mockConfirm.mockResolvedValue(undefined as never)
})

describe('useSubmission 券商备注与交单前置校验', () => {
  it('复合码未填备注时一键交单不提交，交由页面提示左滑填写', async () => {
    orders = [makeOrder({ isCompoundCode: true })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(api.compoundOrdersMissingRemark.value).toHaveLength(1)
    expect(mockConfirm).not.toHaveBeenCalled()
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('左滑保存券商备注：写 orders.remark 并同步本地订单', async () => {
    orders = [makeOrder({ isCompoundCode: true })]
    const api = await mountSubmission()
    const order = api.unsubmittedOrders.value[0]

    const ok = await api.saveOrderRemark(order, '子任务A')

    expect(ok).toBe(true)
    expect(mockPut).toHaveBeenCalledWith('/user/orders/o_1/remark', { remark: '子任务A' })
    expect(order.remark).toBe('子任务A')
    expect(api.compoundOrdersMissingRemark.value).toHaveLength(0)
    expect(mockToast).toHaveBeenCalledWith('券商备注已保存')
  })

  it('保存券商备注失败时不改本地数据并提示', async () => {
    orders = [makeOrder({ isCompoundCode: true })]
    const api = await mountSubmission()
    const order = api.unsubmittedOrders.value[0]
    mockPut.mockResolvedValueOnce({ code: 1, message: '已收单，不可修改', data: null })

    const ok = await api.saveOrderRemark(order, '子任务A')

    expect(ok).toBe(false)
    expect(order.remark).toBe('')
    expect(mockToast).toHaveBeenCalledWith('已收单，不可修改')
  })

  it('选择去微信交单群：未填备注的单批量排除，不发起交单', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', isCompoundCode: true, optionLabel: '任务B' }),
    ]
    const api = await mountSubmission()

    api.excludeOrders(api.compoundOrdersMissingRemark.value.map((order) => order.id))

    expect(api.excludedIds.value).toEqual(['o_1', 'o_2'])
    expect(api.selectedCount.value).toBe(0)
    expect(api.compoundOrdersMissingRemark.value).toHaveLength(0)
    expect(mockPost).not.toHaveBeenCalled()
  })

  it('复合码订单已填备注时，一键交单二次确认并携带备注提交', async () => {
    orders = [makeOrder({ isCompoundCode: true, remark: ' 子任务A ' })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(mockConfirm).toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', {
      excludeIds: [],
      remarks: { o_1: '子任务A' },
    })
  })

  it('已被排除的复合码订单不会进入前置校验与提交', async () => {
    orders = [
      makeOrder({ id: 'o_1', isCompoundCode: true }),
      makeOrder({ id: 'o_2', productName: '普通产品' }),
    ]
    const api = await mountSubmission()

    api.toggleExclude('o_1')
    await api.submitAll()
    await flushPromises()

    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', { excludeIds: ['o_1'] })
  })

  it('纯非复合码订单保持原有流程：直接二次确认并提交（不带 remarks）', async () => {
    orders = [makeOrder({ isCompoundCode: false })]
    const api = await mountSubmission()

    await api.submitAll()
    await flushPromises()

    expect(mockConfirm).toHaveBeenCalled()
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', { excludeIds: [] })
  })
})

describe('useSubmission 左滑资金号与删除', () => {
  it('提交资金号成功后同步订单字段', async () => {
    orders = [makeOrder({ id: 'o_1' })]
    const api = await mountSubmission()
    const order = api.unsubmittedOrders.value[0]

    const ok = await api.submitFundAccountForOrder(order, 'FA123')

    expect(ok).toBe(true)
    expect(mockPost).toHaveBeenCalledWith('/user/orders/fund-account', {
      userId: expect.any(String),
      orderId: 'o_1',
      fundAccount: 'FA123',
    })
    expect(order.fundAccount).toBe('FA123')
  })

  it('删除成功后从待交单列表移除并清掉排除状态', async () => {
    orders = [makeOrder({ id: 'o_1' }), makeOrder({ id: 'o_2' })]
    const api = await mountSubmission()
    api.toggleExclude('o_1')

    const ok = await api.deleteOrderAndSync(api.unsubmittedOrders.value[0])

    expect(ok).toBe(true)
    expect(mockDel).toHaveBeenCalledWith('/user/orders/o_1', { userId: expect.any(String) })
    expect(api.unsubmittedOrders.value.map((order) => order.id)).toEqual(['o_2'])
    expect(api.excludedIds.value).toEqual([])
    expect(mockToast).toHaveBeenCalledWith('已移至回收站')
  })

  it('删除失败时保留列表并提示服务端原因', async () => {
    orders = [makeOrder({ id: 'o_1' })]
    const api = await mountSubmission()
    mockDel.mockResolvedValueOnce({ code: 1, message: '已有审核记录，不可删除', data: null })

    const ok = await api.deleteOrderAndSync(api.unsubmittedOrders.value[0])

    expect(ok).toBe(false)
    expect(api.unsubmittedOrders.value).toHaveLength(1)
    expect(mockToast).toHaveBeenCalledWith('已有审核记录，不可删除')
  })
})
