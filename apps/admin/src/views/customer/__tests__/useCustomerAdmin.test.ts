/**
 * 客户管理分页：卡片视图固定页大小、搜索/重置回到第 1 页并保留筛选参数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, msgError } = vi.hoisted(() => ({
  get: vi.fn(),
  msgError: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get,
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))
vi.mock('element-plus', () => ({
  ElMessage: { success: vi.fn(), error: msgError, info: vi.fn(), warning: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}))

import { useCustomerAdmin } from '../composables/useCustomerAdmin'
import { CARD_PAGE_SIZE, CARD_PAGE_SIZES } from '../utils'

const ok = (data: unknown) => ({ code: 0, message: 'ok', data })

beforeEach(() => {
  window.localStorage.clear()
  get.mockReset()
  get.mockResolvedValue(ok({ list: [], total: 0 }))
  msgError.mockReset()
})

describe('useCustomerAdmin 分页与筛选', () => {
  it('只保留卡片视图：默认每页 12 条，页大小选项为 12/24/48', () => {
    const { pagination, pageSizes } = useCustomerAdmin()

    expect(pagination.pageSize).toBe(CARD_PAGE_SIZE)
    expect([...pageSizes]).toEqual(CARD_PAGE_SIZES)
  })

  it('搜索保留关键字与筛选并回到第 1 页，不再携带排序参数', async () => {
    const { searchKeyword, searchPayMethod, searchStatus, pagination, handleSearch } = useCustomerAdmin()
    searchKeyword.value = '云帆'
    searchPayMethod.value = 'wechat'
    searchStatus.value = 'active'
    pagination.page = 3

    handleSearch()

    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(get.mock.calls[0][1]).toMatchObject({
      keyword: '云帆',
      payMethod: 'wechat',
      status: 'active',
      page: 1,
      pageSize: CARD_PAGE_SIZE,
    })
    expect(get.mock.calls[0][1]).not.toHaveProperty('sortBy')
    expect(get.mock.calls[0][1]).not.toHaveProperty('sortOrder')
  })

  it('重置清空筛选条件并回到第 1 页', async () => {
    const { searchKeyword, searchPayMethod, searchStatus, pagination, handleReset } = useCustomerAdmin()
    searchKeyword.value = '云帆'
    searchPayMethod.value = 'wechat'
    searchStatus.value = 'active'
    pagination.page = 2

    handleReset()

    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(searchKeyword.value).toBe('')
    expect(searchPayMethod.value).toBe('')
    expect(searchStatus.value).toBe('')
    expect(get.mock.calls[0][1]).toMatchObject({ page: 1 })
  })
})
