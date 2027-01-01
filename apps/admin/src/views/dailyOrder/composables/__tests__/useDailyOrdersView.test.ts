/**
 * 每日订单页逻辑下沉后的回归基线：默认日期、空分组与备注长度上限。
 */
import { describe, it, expect, vi } from 'vitest'
import { useDailyOrdersView } from '../useDailyOrdersView'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: {}, query: {} }),
}))

describe('useDailyOrdersView', () => {
  it('默认查询当天，未加载时无分组数据', () => {
    const view = useDailyOrdersView()

    expect(view.date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(view.groups.value).toEqual([])
    expect(view.loading.value).toBe(false)
    expect(view.remarkMode.value).toBe('receive')
  })

  it('备注长度上限与后端字段一致', () => {
    const view = useDailyOrdersView()

    expect(view.REMARK_MAX_LENGTH).toBe(500)
  })
})
