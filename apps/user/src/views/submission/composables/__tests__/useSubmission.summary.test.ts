/**
 * 交单中心页签与底部「交单」角标必须共用同一份汇总状态：
 * 页面刷新后的计数要立刻反映到角标，反之亦然。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
import { useSubmission } from '../useSubmission'
import {
  loadSubmissionSummary,
  resetSubmissionSummary,
  useSubmissionSummary,
} from '../../../../composables/useSubmissionSummary'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)

const summaryResponse = (unsubmitted: number) => ({
  code: 0,
  message: 'ok',
  data: { unsubmitted, pendingReceipt: 0, received: 0 },
})

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
})

describe('useSubmission 汇总计数', () => {
  it('页签计数与底部角标读取同一个汇总对象', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/orders') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
      }
      return Promise.resolve(summaryResponse(68))
    })

    let api!: ReturnType<typeof useSubmission>
    mount(
      defineComponent({
        setup() {
          api = useSubmission()
          return () => h('div')
        },
      }),
    )
    await flushPromises()

    const { summary } = useSubmissionSummary()
    expect(api.summary).toBe(summary)
    expect(api.summary.unsubmitted).toBe(68)

    // 角标侧刷新到 70 后，页面页签同步显示 70（同一数据源）
    mockGet.mockResolvedValueOnce(summaryResponse(70))
    await loadSubmissionSummary()
    expect(api.summary.unsubmitted).toBe(70)
  })
})
