/**
 * 佣金列表分页：页码越界回退时，loading 必须等内层请求结束再复位。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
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
