/**
 * 待收单页签 composable：全量分页拉取后分组、逐单撤回、整页一键撤销。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h, ref, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, post } from '@promo/shared/utils/request'
import { showConfirmDialog, showToast } from 'vant'
import { usePendingReceipt } from '../usePendingReceipt'
import type { SubmissionGroupBy } from '../submissionData'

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
const mockConfirm = vi.mocked(showConfirmDialog)

const orders = [
  {
    id: 'o_1',
    productName: '产品A',
    optionLabel: '选项A',
    userName: '张三',
    userPhone: '13800000001',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 09:00:00',
    submittedAt: '2026-12-14 11:00:00',
  },
  {
    id: 'o_2',
    productName: '产品A',
    optionLabel: '选项A',
    userName: '李四',
    userPhone: '13900000002',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 10:00:00',
    submittedAt: '2026-12-14 12:00:00',
  },
]

const mountPendingReceipt = async () => {
  const groupBy: Ref<SubmissionGroupBy> = ref('customer')
  const loadUnsubmitted = vi.fn().mockResolvedValue(true)
  const loadSummary = vi.fn().mockResolvedValue(undefined)
  let api!: ReturnType<typeof usePendingReceipt>
  mount(
    defineComponent({
      setup() {
        api = usePendingReceipt({
          groupBy,
          dateRange: () => ({ start: '', end: '' }),
          loadUnsubmitted,
          loadSummary,
        })
        return () => h('div')
      },
    }),
  )
  await api.loadPendingReceipt()
  await flushPromises()
  return { api, groupBy, loadUnsubmitted, loadSummary }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfirm.mockResolvedValue(undefined as never)
  mockGet.mockResolvedValue({ code: 0, message: 'ok', data: { list: orders, total: 2 } } as never)
})

describe('usePendingReceipt 待收单', () => {
  it('全量拉取后按客户分组，组内按交单时间升序；删除后移除行并减少总量', async () => {
    const { api } = await mountPendingReceipt()

    expect(api.pendingReceiptState.total).toBe(2)
    expect(api.pendingReceiptState.page).toBe(1)
    expect(api.pendingReceiptGroups.value.map((group) => group.title)).toEqual(['李四', '张三'])
    expect(api.pendingReceiptTruncated.value).toBe(false)

    api.removeOrder(orders[0] as never)
    expect(api.pendingReceiptState.list.map((order) => order.id)).toEqual(['o_2'])
    expect(api.pendingReceiptState.total).toBe(1)
    expect(api.pendingReceiptGroups.value).toHaveLength(1)
  })

  it('一键撤销提交整页订单，成功后刷新待收单、待交单与汇总计数', async () => {
    mockPost.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { revoked: 2, skipped: 0, skippedReasons: [] },
    } as never)
    const { api, loadUnsubmitted, loadSummary } = await mountPendingReceipt()

    await api.revokeAllPendingReceipt()

    expect(mockPost).toHaveBeenCalledWith('/user/orders/revoke', { orderIds: ['o_1', 'o_2'] })
    expect(showToast).toHaveBeenCalledWith('已撤销 2 单')
    expect(loadUnsubmitted).toHaveBeenCalledTimes(1)
    expect(loadSummary).toHaveBeenCalledTimes(1)
    expect(api.revoking.value).toBe(false)
  })
})
