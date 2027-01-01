/**
 * 待交单页签 composable：全量加载后按客户分组、排除式勾选、一键交单。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h, ref, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, post } from '@promo/shared/utils/request'
import { showConfirmDialog, showToast } from 'vant'
import { useUnsubmitted } from '../useUnsubmitted'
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
  },
  {
    id: 'o_2',
    productId: 'p_1',
    userId: 'u_1',
    productName: '产品A',
    optionLabel: '选项A',
    userName: '张三',
    userPhone: '13800000001',
    productPrice: 100,
    status: 'pending',
    createdAt: '2026-12-14 09:00:00',
    submittedAt: '',
    isCompoundCode: false,
    remark: '',
  },
]

const mountUnsubmitted = async () => {
  const groupBy: Ref<SubmissionGroupBy> = ref('customer')
  const loadSummary = vi.fn().mockResolvedValue(undefined)
  const resetExpandedGroups = vi.fn()
  let api!: ReturnType<typeof useUnsubmitted>
  mount(
    defineComponent({
      setup() {
        api = useUnsubmitted({ groupBy, loadSummary, resetExpandedGroups })
        return () => h('div')
      },
    }),
  )
  await api.loadUnsubmitted()
  await flushPromises()
  return { api, groupBy, loadSummary, resetExpandedGroups }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockConfirm.mockResolvedValue(undefined as never)
  mockGet.mockResolvedValue({ code: 0, message: 'ok', data: { list: orders, total: 2 } } as never)
})

describe('useUnsubmitted 待交单', () => {
  it('加载后按客户分组，排除的例外单不计入本次交单数量，删除后同步清理排除项', async () => {
    const { api } = await mountUnsubmitted()

    expect(api.unsubmittedOrders.value.map((order) => order.id)).toEqual(['o_1', 'o_2'])
    expect(api.unsubmittedGroups.value).toHaveLength(1)
    expect(api.unsubmittedGroups.value[0].title).toBe('张三')
    expect(api.selectedCount.value).toBe(2)

    api.toggleExclude('o_1')
    expect(api.isExcluded('o_1')).toBe(true)
    expect(api.selectedCount.value).toBe(1)
    expect(api.groupSelectedCount(api.unsubmittedGroups.value[0])).toBe(1)

    api.removeOrder(orders[0] as never)
    expect(api.unsubmittedOrders.value.map((order) => order.id)).toEqual(['o_2'])
    expect(api.isExcluded('o_1')).toBe(false)
  })

  it('一键交单只提交排除项，成功后清空排除并回调刷新与重置展开状态', async () => {
    mockPost.mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { submittedCount: 1, groups: [] },
    } as never)
    const { api, resetExpandedGroups, loadSummary } = await mountUnsubmitted()

    api.excludeOrders(['o_1'])
    await api.submitAll()

    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: '确认交单', message: expect.stringContaining('排除 1 单') })
    )
    expect(mockPost).toHaveBeenCalledWith('/user/orders/submit', { excludeIds: ['o_1'] })
    expect(api.excludedIds.value).toEqual([])
    expect(resetExpandedGroups).toHaveBeenCalledTimes(1)
    expect(loadSummary).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('已交单 1 单')
  })
})
