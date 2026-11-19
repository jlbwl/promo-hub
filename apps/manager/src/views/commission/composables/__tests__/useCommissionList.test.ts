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
