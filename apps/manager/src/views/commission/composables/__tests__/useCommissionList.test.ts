/**
 * 佣金列表分页：页码越界回退时，loading 必须等内层请求结束再复位。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ElMessageBox } from 'element-plus'
import { get, put } from '@promo/shared/utils/request'
import { useCommissionList } from '../useCommissionList'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  put: vi.fn(),
}))

vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
  ElMessageBox: { confirm: vi.fn(), prompt: vi.fn() },
}))

const okResponse = { code: 0, data: { list: [], total: 0 } }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useCommissionList 分页越界', () => {
  it('回退到最后一页时等内层请求完成再结束 loading', async () => {
    let resolveSecond!: (value: unknown) => void
    const secondResponse = new Promise((resolve) => {
      resolveSecond = resolve
    })

    vi.mocked(get)
      .mockResolvedValueOnce(okResponse as never)
      .mockReturnValueOnce(secondResponse as never)

    const api = useCommissionList()
    api.pagination.page = 3

    const pending = api.fetchData()
    await flushPromises()

    // 内层请求仍在飞行中，loading 不应提前复位
    expect(get).toHaveBeenCalledTimes(2)
    expect(api.pagination.page).toBe(1)
    expect(api.loading.value).toBe(true)

    resolveSecond(okResponse)
    await pending

    expect(api.loading.value).toBe(false)
    expect(api.tableData.value).toEqual([])
  })
})

describe('useCommissionList 每页条数切换', () => {
  it('切换每页条数后回到第一页，并按新 pageSize 重新请求', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)

    const api = useCommissionList()
    api.pagination.page = 3
    api.pagination.pageSize = 30

    api.handlePageSizeChange()
    await flushPromises()

    expect(api.pagination.page).toBe(1)
    expect(get).toHaveBeenCalledWith('/orders', expect.objectContaining({ page: 1, pageSize: 30 }))
  })
})

describe('useCommissionList 复合码重单确认', () => {
  it('提示里展示券商备注，确认后带 force 重发审核', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)
    vi.mocked(ElMessageBox.confirm).mockResolvedValue('confirm' as never)
    vi.mocked(put)
      .mockRejectedValueOnce(
        Object.assign(new Error('该客户已有同产品在流程中的订单，请确认是否重复'), {
          code: 409,
          data: {
            conflict: {
              id: 'o0',
              userName: '柯紫钰',
              productName: '中行三方-数据',
              optionLabel: '中行三方一拖三数据单',
              productPrice: 9,
              status: 'approved',
              createdAt: '2026-12-01 10:00:00',
              remark: '国泰',
            },
          },
        }) as never
      )
      .mockResolvedValueOnce({} as never)

    const api = useCommissionList()
    const approved = await api.handleApprove({ id: 'o1', productName: '中行三方-数据', productPrice: 9 } as never)

    expect(approved).toBe(true)
    expect(ElMessageBox.confirm).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('选项：中行三方一拖三数据单 / 券商备注：国泰'),
      '同客户同产品提醒',
      expect.objectContaining({ confirmButtonText: '仍要通过' })
    )
    expect(put).toHaveBeenNthCalledWith(2, '/orders/o1/review', { action: 'approve', force: true })
  })

  it('用户取消确认时返回 false，明细弹窗据此不刷新', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)
    vi.mocked(ElMessageBox.confirm).mockRejectedValue('cancel' as never)

    const api = useCommissionList()
    const approved = await api.handleApprove({ id: 'o1', productName: '中行三方-数据', productPrice: 9 } as never)

    expect(approved).toBe(false)
    expect(put).not.toHaveBeenCalled()
  })
})

describe('useCommissionList 用户姓名排序', () => {
  it('姓名升序走服务端排序并回到第一页', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)

    const api = useCommissionList()
    api.pagination.page = 3

    api.handleSortChange({ prop: 'userName', order: 'ascending' })
    await flushPromises()

    expect(api.pagination.page).toBe(1)
    expect(api.sortBy.value).toBe('userName')
    expect(api.sortOrder.value).toBe('asc')
    expect(get).toHaveBeenCalledWith(
      '/orders',
      expect.objectContaining({ page: 1, orderBy: 'userName', sortOrder: 'asc' })
    )
  })

  it('姓名降序切换方向后重新请求', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)

    const api = useCommissionList()
    api.handleSortChange({ prop: 'userName', order: 'ascending' })
    api.handleSortChange({ prop: 'userName', order: 'descending' })
    await flushPromises()

    expect(api.sortOrder.value).toBe('desc')
    expect(get).toHaveBeenCalledWith(
      '/orders',
      expect.objectContaining({ orderBy: 'userName', sortOrder: 'desc' })
    )
  })

  it('第三次点击取消排序，回到默认做单时间倒序', async () => {
    vi.mocked(get).mockResolvedValue(okResponse as never)

    const api = useCommissionList()
    api.handleSortChange({ prop: 'userName', order: 'ascending' })
    vi.mocked(get).mockClear()

    api.handleSortChange({ prop: 'userName', order: null })
    await flushPromises()

    expect(api.sortBy.value).toBe('')
    expect(api.sortOrder.value).toBe('')
    const params = vi.mocked(get).mock.calls[0][1] as Record<string, unknown>
    expect(params.orderBy).toBeUndefined()
    expect(params.sortOrder).toBeUndefined()
  })
})
