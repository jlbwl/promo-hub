/**
 * 核销页逻辑下沉后的回归基线：状态/动作文案、凭证大小、分页初始值。
 */
import { describe, it, expect, vi } from 'vitest'
import { useCommissionSettlementView } from '../useCommissionSettlementView'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: {}, query: {} }),
}))

describe('useCommissionSettlementView', () => {
  it('状态与动作文案按既定映射输出', () => {
    const view = useCommissionSettlementView()

    expect(view.statusMeta('paid')).toEqual({ label: '已打款', type: 'success' })
    expect(view.statusMeta('unknown')).toEqual({ label: 'unknown', type: 'info' })
    // 尾款的「作废」在移动端菜单里叫「退款作废尾款」
    expect(view.actionLabel('cancel', 'tail')).toBe('退款作废尾款')
    expect(view.actionLabel('mark_paid')).toBe('标记已打款')
  })

  it('凭证大小展示与分页初始值保持不变', () => {
    const view = useCommissionSettlementView()

    expect(view.formatSize(0)).toBe('0 B')
    expect(view.formatSize(2048)).toBe('2.0 KB')
    expect(view.formatSize(3 * 1024 * 1024)).toBe('3.0 MB')
    expect(view.pagination.page).toBe(1)
    expect(view.list.value).toEqual([])
  })
})
