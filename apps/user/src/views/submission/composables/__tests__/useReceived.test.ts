/**
 * 已收单页签 composable：按收单自然日折叠（天数分页）、关键词搜索、条件筛选与删除同步。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { get } from '@promo/shared/utils/request'
import { useReceived } from '../useReceived'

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

const dayOrders = [
  {
    id: 'o_1',
    productName: '产品A',
    optionLabel: '',
    userName: '张三',
    userPhone: '13800000001',
    productPrice: 100,
    status: 'received',
    createdAt: '2026-12-14 09:00:00',
    submittedAt: '2026-12-14 11:00:00',
    receivedAt: '2026-12-15 10:00:00',
  },
]

const daysPayload = [
  {
    date: '2026-12-15',
    count: 1,
    amount: 100,
    orders: dayOrders,
    hasMore: false,
  },
]

const mountReceived = async () => {
  let api!: ReturnType<typeof useReceived>
  mount(
    defineComponent({
      setup() {
        api = useReceived({
          dateRange: () => ({ start: '2026-12-01', end: '2026-12-31' }),
          isActiveTab: () => true,
        })
        return () => h('div')
      },
    }),
  )
  await api.loadReceived()
  await flushPromises()
  return api
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { list: dayOrders, total: 1, days: daysPayload, totalDays: 1 },
  } as never)
})

describe('useReceived 已收单', () => {
  it('按天分组拉取：下发交单日期区间与 groupBy=receivedDay，天分组落到状态', async () => {
    const api = await mountReceived()

    expect(mockGet).toHaveBeenCalledWith(
      '/orders',
      expect.objectContaining({ groupBy: 'receivedDay', page: 1, pageSize: 7 })
    )
    expect(api.receivedState.days.map((day) => day.date)).toEqual(['2026-12-15'])
    expect(api.receivedState.totalDays).toBe(1)
    expect(api.listPageCount(api.receivedState)).toBe(1)
  })

  it('删除当天最后一单后整组移除并减少天数，天数分页随之回落到 1 页', async () => {
    const api = await mountReceived()

    api.removeOrder(dayOrders[0] as never)

    expect(api.receivedState.list).toEqual([])
    expect(api.receivedState.days).toEqual([])
    expect(api.receivedState.total).toBe(0)
    expect(api.receivedState.totalDays).toBe(0)
    expect(api.listPageCount(api.receivedState)).toBe(1)
  })

  it('按天折叠：收起后判断为已折叠，全部收起时给出提示状态', async () => {
    const api = await mountReceived()

    expect(api.isReceivedDayExpanded('2026-12-15')).toBe(true)
    expect(api.receivedAllCollapsed.value).toBe(false)

    api.toggleReceivedDay('2026-12-15')

    expect(api.isReceivedDayExpanded('2026-12-15')).toBe(false)
    expect(api.receivedAllCollapsed.value).toBe(true)
  })
})
