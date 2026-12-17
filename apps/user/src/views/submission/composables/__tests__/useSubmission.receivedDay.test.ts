/**
 * 交单中心「已收单」按天折叠：
 * - 服务端 groupBy=receivedDay 以「天」分页，天摘要（单量/金额合计）与天内明细直接使用；
 * - 服务端未下发 days 时按收单时间兜底归日，跨天边界与北京时区必须正确；
 * - 折叠默认全部展开，切页签 / 改日期 / 改关键词后重置；
 * - 天页为空自动回退上一页；删除当天最后一单时整组移除。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get, del } from '@promo/shared/utils/request'
import { buildReceivedDayGroups, useSubmission } from '../useSubmission'
import { resetSubmissionSummary } from '../../../../composables/useSubmissionSummary'

vi.mock('@promo/shared/utils/request', () => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}))

vi.mock('vant', () => ({
  showToast: vi.fn(),
  showConfirmDialog: vi.fn(),
}))

const mockGet = vi.mocked(get)
const mockDel = vi.mocked(del)

const makeOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o_1',
  productId: 'p_1',
  userId: '',
  productName: '产品A',
  optionLabel: '选项A',
  userName: '张三',
  userPhone: '13800000001',
  productPrice: 100,
  status: 'approved',
  createdAt: '2026-12-18 10:00:00',
  submittedAt: '2026-12-18 11:00:00',
  receivedAt: '2026-12-18 12:00:00',
  ...overrides,
})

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

const summaryResponse = {
  code: 0,
  message: 'ok',
  data: { unsubmitted: 0, pendingReceipt: 0, received: 0 },
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('user_token', 't')
  resetSubmissionSummary()
  mockDel.mockResolvedValue({ code: 0, message: 'ok', data: null } as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('buildReceivedDayGroups 兜底归日', () => {
  it('23:59:59 与次日 00:00 分到两天，组间日期倒序', () => {
    const groups = buildReceivedDayGroups([
      makeOrder({ id: 'o_early', receivedAt: '2026-12-18 23:59:59' }),
      makeOrder({ id: 'o_late', receivedAt: '2026-12-19 00:00:00' }),
    ] as never)

    expect(groups.map((group) => group.date)).toEqual(['2026-12-19', '2026-12-18'])
    expect(groups[0].orders.map((order) => order.id)).toEqual(['o_late'])
    expect(groups[1].orders.map((order) => order.id)).toEqual(['o_early'])
  })

  it('带时区的收单时间按北京时间归日（UTC 16:30 属于北京次日）', () => {
    const groups = buildReceivedDayGroups([
      makeOrder({ id: 'o_utc_late', receivedAt: '2026-12-18T16:30:00Z' }),
      makeOrder({ id: 'o_utc_edge', receivedAt: '2026-12-18T15:59:59Z' }),
    ] as never)

    expect(groups.map((group) => group.date)).toEqual(['2026-12-19', '2026-12-18'])
    expect(groups[0].orders[0].id).toBe('o_utc_late')
    expect(groups[1].orders[0].id).toBe('o_utc_edge')
  })

  it('组内按收单时间倒序、金额合计保留两位、无收单时间的历史单排最后', () => {
    const groups = buildReceivedDayGroups([
      makeOrder({ id: 'o_a', receivedAt: '2026-12-18 09:00:00', productPrice: 0.1 }),
      makeOrder({ id: 'o_b', receivedAt: '2026-12-18 18:00:00', productPrice: 0.2 }),
      makeOrder({ id: 'o_unknown', receivedAt: '', productPrice: 50 }),
    ] as never)

    expect(groups.map((group) => group.date)).toEqual(['2026-12-18', ''])
    expect(groups[0].orders.map((order) => order.id)).toEqual(['o_b', 'o_a'])
    expect(groups[0].count).toBe(2)
    // 0.1 + 0.2 的浮点误差必须收敛到两位小数
    expect(groups[0].amount).toBe(0.3)
    expect(groups[1].orders.map((order) => order.id)).toEqual(['o_unknown'])
  })
})

describe('useSubmission 已收单按天折叠', () => {
  it('服务端天摘要直接使用：组头单量/金额来自服务端，list 保持扁平明细', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [makeOrder({ id: 'o_1' }), makeOrder({ id: 'o_2', receivedAt: '2026-12-17 09:00:00' })],
          total: 12,
          totalDays: 6,
          days: [
            { date: '2026-12-18', count: 8, amount: 800, orders: [makeOrder({ id: 'o_1' })], hasMore: true },
            { date: '2026-12-17', count: 4, amount: 400, orders: [makeOrder({ id: 'o_2', receivedAt: '2026-12-17 09:00:00' })], hasMore: false },
          ],
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    expect(api.receivedState.days.map((day) => [day.date, day.count, day.amount, day.hasMore])).toEqual([
      ['2026-12-18', 8, 800, true],
      ['2026-12-17', 4, 400, false],
    ])
    expect(api.receivedState.total).toBe(12)
    expect(api.receivedState.totalDays).toBe(6)
    expect(api.receivedState.list.map((order) => order.id)).toEqual(['o_1', 'o_2'])
  })

  it('服务端未下发 days 时按收单时间兜底归日，避免整页空白', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [
            makeOrder({ id: 'o_1', receivedAt: '2026-12-18 23:59:59' }),
            makeOrder({ id: 'o_2', receivedAt: '2026-12-19 00:00:00' }),
          ],
          total: 2,
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    expect(api.receivedState.days.map((day) => day.date)).toEqual(['2026-12-19', '2026-12-18'])
    expect(api.receivedState.totalDays).toBe(2)
  })

  it('天页分页：pageSize 语义是每页天数，且显式带 groupBy=receivedDay', async () => {
    mockGet.mockImplementation((url: string, rawParams?: object) => {
      const params = (rawParams || {}) as Record<string, unknown>
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [],
          total: 20,
          // 20 天 > 每页 7 天，第 2 页才是合法页码
          totalDays: 20,
          days: [{ date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder({ id: 'o_1' })], hasMore: false }],
          page: params?.page,
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()
    mockGet.mockClear()

    api.changeListPage('received', 2)
    await flushPromises()

    const [url, params] = mockGet.mock.calls[mockGet.mock.calls.length - 1] || []
    expect(url).toBe('/orders')
    expect(params).toEqual(
      expect.objectContaining({ page: 2, pageSize: 7, received: 1, groupBy: 'receivedDay', orderBy: 'receivedAt' }),
    )
  })

  it('当前天页被清空时自动回退上一页', async () => {
    mockGet.mockImplementation((url: string, rawParams?: object) => {
      const params = (rawParams || {}) as Record<string, unknown>
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      const page = Number(params?.page || 1)
      if (params?.groupBy === 'receivedDay' && page === 2) {
        return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 1, days: [], totalDays: 1 } })
      }
      if (params?.groupBy === 'receivedDay') {
        return Promise.resolve({
          code: 0,
          message: 'ok',
          data: {
            list: [makeOrder({ id: 'o_1' })],
            total: 1,
            totalDays: 1,
            days: [{ date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder({ id: 'o_1' })], hasMore: false }],
          },
        })
      }
      return Promise.resolve({ code: 0, message: 'ok', data: { list: [], total: 0 } })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.changeListPage('received', 2)
    await flushPromises()

    expect(api.receivedState.page).toBe(1)
    expect(api.receivedState.days.map((day) => day.date)).toEqual(['2026-12-18'])
  })

  it('折叠默认全部展开，点一下收起、再点恢复；全部收起时给出提示标记', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [makeOrder({ id: 'o_1' })],
          total: 1,
          totalDays: 1,
          days: [{ date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder({ id: 'o_1' })], hasMore: false }],
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(true)
    expect(api.receivedAllCollapsed.value).toBe(false)

    api.toggleReceivedDay('2026-12-18')
    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(false)
    expect(api.receivedAllCollapsed.value).toBe(true)

    api.toggleReceivedDay('2026-12-18')
    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(true)
  })

  it('切页签、改日期、改关键词都会重置为默认全部展开', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [makeOrder({ id: 'o_1' })],
          total: 1,
          totalDays: 1,
          days: [{ date: '2026-12-18', count: 1, amount: 100, orders: [makeOrder({ id: 'o_1' })], hasMore: false }],
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    api.toggleReceivedDay('2026-12-18')
    api.setSubmittedDate('2026-12-18')
    await flushPromises()
    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(true)

    api.toggleReceivedDay('2026-12-18')
    api.setReceivedKeyword('张三')
    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(true)

    api.toggleReceivedDay('2026-12-18')
    api.selectTab('unsubmitted')
    await flushPromises()
    api.selectTab('received')
    await flushPromises()
    expect(api.isReceivedDayExpanded('2026-12-18')).toBe(true)
  })

  it('删除当天最后一单时整组移除并扣减天数，不留「共 0 单」的空组头', async () => {
    const onlyOrder = makeOrder({ id: 'o_1', receivedAt: '2026-12-18 12:00:00' })
    const keptOrder = makeOrder({ id: 'o_2', receivedAt: '2026-12-17 12:00:00', productPrice: 200 })
    mockGet.mockImplementation((url: string) => {
      if (url === '/user/orders/submission-summary') return Promise.resolve(summaryResponse)
      return Promise.resolve({
        code: 0,
        message: 'ok',
        data: {
          list: [onlyOrder, keptOrder],
          total: 2,
          totalDays: 2,
          days: [
            { date: '2026-12-18', count: 1, amount: 100, orders: [onlyOrder], hasMore: false },
            { date: '2026-12-17', count: 1, amount: 200, orders: [keptOrder], hasMore: false },
          ],
        },
      })
    })
    const api = await mountSubmission()
    api.selectTab('received')
    await flushPromises()

    await api.deleteOrderAndSync(onlyOrder as never)
    await flushPromises()

    expect(api.receivedState.days.map((day) => day.date)).toEqual(['2026-12-17'])
    expect(api.receivedState.totalDays).toBe(1)
    expect(api.receivedState.total).toBe(1)
  })
})
