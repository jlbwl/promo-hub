/**
 * 结算详情页逻辑下沉后的回归基线：批次 ID、空详情与台账时间占位。
 */
import { describe, it, expect, vi } from 'vitest'
import { useSettlementAdminDetailView } from '../useSettlementAdminDetailView'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: { id: 'batch_1' }, query: {} }),
}))

describe('useSettlementAdminDetailView', () => {
  it('从路由取批次 ID，详情初始为空', () => {
    const view = useSettlementAdminDetailView()

    expect(view.batchId).toBe('batch_1')
    expect(view.detail.value).toBeNull()
    expect(view.loading.value).toBe(false)
  })

  it('台账时间按北京时间展示，空值返回空串', () => {
    const view = useSettlementAdminDetailView()

    expect(view.formatLedgerTime('')).toBe('')
    expect(view.formatLedgerTime('2026-01-02T03:04:00Z')).toBe('2026-01-02 11:04')
  })
})
