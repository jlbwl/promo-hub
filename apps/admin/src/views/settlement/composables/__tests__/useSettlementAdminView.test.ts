/**
 * 管理端结算列表页逻辑下沉后的回归基线：默认页签、分页与空列表初始值。
 */
import { describe, it, expect, vi } from 'vitest'
import { useSettlementAdminView } from '../useSettlementAdminView'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: {}, query: {} }),
}))

describe('useSettlementAdminView', () => {
  it('默认落在待收款页签且列表为空', () => {
    const view = useSettlementAdminView()

    expect(view.activeTab.value).toBe('batch')
    expect(view.list.value).toEqual([])
    expect(view.pagination.page).toBe(1)
    expect(view.loading.value).toBe(false)
  })
})
