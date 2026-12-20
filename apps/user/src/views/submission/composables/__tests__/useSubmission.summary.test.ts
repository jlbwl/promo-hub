/**
 * 交单中心页签与底部「交单」角标必须共用同一份汇总状态：
 * 页面刷新后的计数要立刻反映到角标，反之亦然。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
import { useSubmission } from '../useSubmission'
import { exportSubmissionOrders } from '../../exportOrders'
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

// 保留参数构造函数，仅替换真正执行导出的副作用函数
vi.mock('../../exportOrders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../exportOrders')>()
  return { ...actual, exportSubmissionOrders: vi.fn() }
})

const mockGet = vi.mocked(get)
const mockExportOrders = vi.mocked(exportSubmissionOrders)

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

/** 挂载一个只用于驱动 useSubmission 的宿主组件 */
const mountSubmission = async (): Promise<ReturnType<typeof useSubmission>> => {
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
  return api
}

describe('useSubmission 汇总计数', () => {
  it('页签计数与底部角标读取同一个汇总对象', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/orders') {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
      }
      return Promise.resolve(summaryResponse(68))
    })

    const api = await mountSubmission()

    const { summary } = useSubmissionSummary()
    expect(api.summary).toBe(summary)
    expect(api.summary.unsubmitted).toBe(68)

    // 角标侧刷新到 70 后，页面页签同步显示 70（同一数据源）
    mockGet.mockResolvedValueOnce(summaryResponse(70))
    await loadSubmissionSummary()
    expect(api.summary.unsubmitted).toBe(70)
  })
})

describe('useSubmission 交单日期筛选', () => {
  // total 设为 50 以便翻到第 2 页，验证切换日期会回到第 1 页
  const pageResponse = () => ({ code: 0, message: 'ok', data: { list: [], total: 50 } })

  beforeEach(() => {
    mockGet.mockImplementation(() => Promise.resolve(pageResponse()))
  })

  it('待收单选择日期后按全量分页参数拉取，不再强制交单时间排序', async () => {
    const api = await mountSubmission()

    api.selectTab('pendingReceipt')
    await flushPromises()
    api.changeListPage('pendingReceipt', 2)
    await flushPromises()

    mockGet.mockClear()
    api.setSubmittedDate('2026-12-05')
    await flushPromises()

    const calls = mockGet.mock.calls
    const [url, params] = calls[calls.length - 1] || []
    expect(url).toBe('/orders')
    expect(params).toEqual(
      expect.objectContaining({
        page: 1,
        pageSize: 100,
        submitted: 1,
        received: 0,
        submittedStartDate: '2026-12-05',
        submittedEndDate: '2026-12-05',
      }),
    )
    // 日期筛选不再附带交单时间排序，列表顺序由前端分组与组内规则决定
    expect(params).not.toHaveProperty('orderBy')
  })

  it('清除日期后不再携带交单日期参数', async () => {
    const api = await mountSubmission()

    api.selectTab('received')
    await flushPromises()
    api.setSubmittedDate('2026-12-05')
    await flushPromises()

    mockGet.mockClear()
    api.setSubmittedDate('')
    await flushPromises()

    const calls = mockGet.mock.calls
    const [, params] = calls[calls.length - 1] || []
    expect(params).toEqual(expect.objectContaining({ received: 1, page: 1 }))
    expect(params).not.toHaveProperty('submittedStartDate')
    expect(params).not.toHaveProperty('submittedEndDate')
    // 已收单固定按收单时间倒序（与按天折叠口径一致），清日期不影响排序参数
    expect(params).toEqual(expect.objectContaining({ orderBy: 'receivedAt', groupBy: 'receivedDay' }))
  })
})

describe('useSubmission 导出', () => {
  const pageResponse = () => ({ code: 0, message: 'ok', data: { list: [], total: 50 } })

  beforeEach(() => {
    mockGet.mockImplementation(() => Promise.resolve(pageResponse()))
  })

  it('按当前页签与收单日期触发导出', async () => {
    mockExportOrders.mockResolvedValue({ count: 12, fileName: 'x.xlsx' })
    const api = await mountSubmission()

    api.selectTab('received')
    await flushPromises()
    api.setSubmittedDate('2026-12-05')
    await flushPromises()

    await api.exportFilteredOrders()

    // 日期只有一个维度（收单日期，单日时起止相同）；第 5 个参数是筛选条件，无筛选时为默认值
    expect(mockExportOrders).toHaveBeenCalledWith(
      'received',
      { start: '2026-12-05', end: '2026-12-05' },
      expect.any(Date),
      '',
      { status: 'all', submitted: 'all' }
    )
  })

  it('待交单页签不触发导出（没有交单时间、不参与日期筛选）', async () => {
    const api = await mountSubmission()

    await api.exportFilteredOrders()

    expect(mockExportOrders).not.toHaveBeenCalled()
  })
})
