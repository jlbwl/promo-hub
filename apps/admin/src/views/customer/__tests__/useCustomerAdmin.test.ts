/**
 * 团队收款信息分页：卡片视图固定页大小、默认不带筛选参数、搜索回第 1 页。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { get, put, msgError } = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  msgError: vi.fn(),
}))

vi.mock('@promo/shared/utils/request', () => ({
  get,
  post: vi.fn(),
  put,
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

  it('默认加载不携带收款方式/状态等筛选参数，数据范围与移除前一致', async () => {
    const { loadData } = useCustomerAdmin()

    await loadData()

    expect(get).toHaveBeenCalledTimes(1)
    const params = get.mock.calls[0][1]
    expect(params).toMatchObject({ page: 1, pageSize: CARD_PAGE_SIZE })
    expect(params).not.toHaveProperty('payMethod')
    expect(params).not.toHaveProperty('status')
    expect(params).not.toHaveProperty('sortBy')
    expect(params).not.toHaveProperty('sortOrder')
  })

  it('搜索保留关键字并回到第 1 页', async () => {
    const { searchKeyword, pagination, handleSearch } = useCustomerAdmin()
    searchKeyword.value = '云帆'
    pagination.page = 3

    handleSearch()

    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(get.mock.calls[0][1]).toMatchObject({
      keyword: '云帆',
      page: 1,
      pageSize: CARD_PAGE_SIZE,
    })
    expect(get.mock.calls[0][1]).not.toHaveProperty('payMethod')
    expect(get.mock.calls[0][1]).not.toHaveProperty('status')
  })
})

describe('updateCustomerPaymentInfo', () => {
  it('非临时卡只提交收款方式、收款人姓名与收款账号，不改动团队名/状态等字段', async () => {
    put.mockResolvedValue(ok(null))
    const { updateCustomerPaymentInfo } = useCustomerAdmin()

    await updateCustomerPaymentInfo('cust_1', {
      payMethod: 'wechat',
      contactName: '李四',
      cardNo: 'wx_lisi_2026',
    })

    expect(put).toHaveBeenCalledWith('/admin/customers/cust_1', {
      payMethod: 'wechat',
      contactName: '李四',
      cardNo: 'wx_lisi_2026',
    })
  })
})
