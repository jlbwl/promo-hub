import { describe, it, expect, beforeEach, vi } from 'vitest'
import { get } from '@promo/shared/utils/request'
import {
  loadSubmissionSummary,
  resetSubmissionSummary,
  useSubmissionSummary,
} from '../useSubmissionSummary'

vi.mock('@promo/shared/utils/request', () => ({ get: vi.fn() }))

const mockGet = vi.mocked(get)

interface SummaryResponse {
  code: number
  message: string
  data: { unsubmitted: number; pendingReceipt: number; received: number }
}

const summaryResponse = (unsubmitted: number): SummaryResponse => ({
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

describe('useSubmissionSummary 交单汇总唯一数据源', () => {
  it('角标与页签读取同一份响应式状态', () => {
    const badge = useSubmissionSummary()
    const page = useSubmissionSummary()

    expect(badge.summary).toBe(page.summary)
  })

  it('任意一处刷新后两处同时拿到最新计数', async () => {
    mockGet.mockResolvedValueOnce(summaryResponse(68))
    const badge = useSubmissionSummary()
    const page = useSubmissionSummary()

    await badge.loadSummary()

    expect(mockGet).toHaveBeenCalledWith('/user/orders/submission-summary')
    expect(badge.summary.unsubmitted).toBe(68)
    expect(page.summary.unsubmitted).toBe(68)
  })

  it('并发乱序返回时只采纳最后一次请求，旧计数不覆盖新计数', async () => {
    let resolveFirst: ((value: SummaryResponse) => void) | undefined
    let resolveSecond: ((value: SummaryResponse) => void) | undefined
    mockGet
      .mockImplementationOnce(() => new Promise<SummaryResponse>((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise<SummaryResponse>((resolve) => { resolveSecond = resolve }))

    const { summary, loadSummary } = useSubmissionSummary()
    const first = loadSummary()
    const second = loadSummary()

    // 后发请求先返回 68，先发请求随后返回旧值 66，最终应保留 68
    resolveSecond?.(summaryResponse(68))
    await second
    resolveFirst?.(summaryResponse(66))
    await first

    expect(summary.unsubmitted).toBe(68)
  })

  it('请求失败保留上一次计数，不清零闪烁', async () => {
    mockGet.mockResolvedValueOnce(summaryResponse(68))
    const { summary, loadSummary } = useSubmissionSummary()
    await loadSummary()

    mockGet.mockRejectedValueOnce(new Error('network down'))
    await loadSummary()

    expect(summary.unsubmitted).toBe(68)
  })

  it('未登录不发请求', async () => {
    localStorage.clear()

    await loadSubmissionSummary()

    expect(mockGet).not.toHaveBeenCalled()
  })

  it('退出登录后复位计数', async () => {
    mockGet.mockResolvedValueOnce(summaryResponse(68))
    const { summary, loadSummary } = useSubmissionSummary()
    await loadSummary()
    expect(summary.unsubmitted).toBe(68)

    resetSubmissionSummary()

    expect(summary).toEqual({ unsubmitted: 0, pendingReceipt: 0, received: 0 })
  })
})
