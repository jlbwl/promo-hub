/**
 * 交单中心页逻辑下沉后的回归基线：天分组标题、面板 id、驳回原因与日期标签。
 */
import { describe, it, expect, vi } from 'vitest'
import { useSubmissionView } from '../useSubmissionView'

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useRoute: () => ({ params: {}, query: {} }),
}))

describe('useSubmissionView', () => {
  it('已收单天分组标题：未知 / 具体日期（跨年带年份）', () => {
    const view = useSubmissionView()

    expect(view.receivedDayTitle('')).toBe('收单时间未知')
    expect(view.receivedDayTitle('2020-12-18')).toBe('2020年12月18日')
  })

  it('天分组面板 id 与驳回原因只在该出现时出现', () => {
    const view = useSubmissionView()

    expect(view.receivedDayPanelId('2026-01-01')).toBe('received-day-2026-01-01')
    expect(view.receivedDayPanelId('')).toBe('received-day-unknown')
    expect(view.rejectReasonText({ status: 'pending', rejectReason: '不合格' } as never)).toBe('')
    expect(view.rejectReasonText({ status: 'rejected', rejectReason: ' 资料缺失 ' } as never)).toBe(
      '资料缺失'
    )
  })
})
