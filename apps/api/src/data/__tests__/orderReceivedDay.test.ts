/**
 * 已收单按天折叠（groupBy=receivedDay）：
 * - 分页单位是「天」，同一天不会被页边界切开；
 * - 天摘要（单量 + 金额合计）由服务端聚合，与日历角标同源；
 * - 天内明细按收单时间倒序，超过单日上限置 hasMore；
 * - 非分组场景支持 orderBy=receivedAt 排序，供导出与列表复用。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { query, queryOne } from '../../db.js'
import { getOrdersPaginated } from '../order.js'

const mockQuery = vi.mocked(query)
const mockQueryOne = vi.mocked(queryOne)

const sqlsOf = () => mockQuery.mock.calls.map((call) => String(call[0]))

describe('data/order.ts 已收单按天折叠', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('按收单日返回天摘要与天内明细，list 为扁平明细', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 3 })
    mockQueryOne.mockResolvedValueOnce({ totalDays: 2 })
    mockQuery.mockResolvedValueOnce([
      { date: '2026-12-18', count: 2, amountCents: '25050' },
      { date: '2026-12-17', count: 1, amountCents: '10000' },
    ])
    mockQuery.mockResolvedValueOnce([
      { id: 'o_2', productPriceCents: 10050, productPrice: '100.50' },
      { id: 'o_1', productPriceCents: 15000, productPrice: '150.00' },
    ])
    mockQuery.mockResolvedValueOnce([{ id: 'o_0', productPriceCents: 10000, productPrice: '100.00' }])

    const result = await getOrdersPaginated({
      userId: 'u_1',
      received: true,
      groupBy: 'receivedDay',
      page: 1,
      pageSize: 7,
    })

    expect(result.total).toBe(3)
    expect(result.totalDays).toBe(2)
    expect(result.days?.map((day) => day.date)).toEqual(['2026-12-18', '2026-12-17'])
    expect(result.days?.[0].count).toBe(2)
    // 分镜像列转元、保留两位
    expect(result.days?.[0].amount).toBe(250.5)
    expect(result.days?.[0].hasMore).toBe(false)
    expect(result.days?.[0].orders.map((order) => order.id)).toEqual(['o_2', 'o_1'])
    expect(result.days?.[1].orders.map((order) => order.id)).toEqual(['o_0'])
    // 扁平明细与天内明细同源、顺序一致
    expect(result.list.map((order) => order.id)).toEqual(['o_2', 'o_1', 'o_0'])
    expect(result.list[0].productPrice).toBe(100.5)
  })

  it('天摘要按 markedAt 归日聚合，天内明细按收单时间倒序并带单日上限', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 1 })
    mockQueryOne.mockResolvedValueOnce({ totalDays: 1 })
    mockQuery.mockResolvedValueOnce([{ date: '2026-12-18', count: 1, amountCents: 10000 }])
    mockQuery.mockResolvedValueOnce([{ id: 'o_1', productPriceCents: 10000, productPrice: '100.00' }])

    await getOrdersPaginated({ received: true, groupBy: 'receivedDay', page: 1, pageSize: 7 })

    const sqls = sqlsOf()
    // 天数统计与天摘要都走 DATE_FORMAT(markedAt) 归日
    expect(String(mockQueryOne.mock.calls[1][0])).toContain('COUNT(DISTINCT DATE(rc.markedAt))')
    expect(sqls[0]).toContain("DATE_FORMAT(rc.markedAt, '%Y-%m-%d')")
    expect(sqls[0]).toContain('GROUP BY date')
    expect(sqls[0]).toContain('ORDER BY date DESC')
    expect(sqls[0]).toContain('daily_order_receipts rc ON rc.orderId = orders.id')

    // 天内明细：收单时间倒序 + id 兜底，单日限 200 条
    expect(sqls[1]).toContain('ORDER BY rc.markedAt DESC, id DESC')
    const detailParams = (mockQuery.mock.calls[1][1] || []) as unknown[]
    expect(detailParams).toContain('2026-12-18 00:00:00')
    expect(detailParams[detailParams.length - 1]).toBe(200)
  })

  it('分页参数以「天」为单位：第 2 页 offset = 每页天数', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 20 })
    mockQueryOne.mockResolvedValueOnce({ totalDays: 20 })
    mockQuery.mockResolvedValueOnce([])

    const result = await getOrdersPaginated({
      received: true,
      groupBy: 'receivedDay',
      page: 2,
      pageSize: 7,
    })

    expect(result.days).toEqual([])
    const summaryParams = (mockQuery.mock.calls[0][1] || []) as unknown[]
    expect(summaryParams.slice(-2)).toEqual([7, 7])
  })

  it('单日单量超过上限时标记 hasMore，明细仍只返回上限条数', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 500 })
    mockQueryOne.mockResolvedValueOnce({ totalDays: 1 })
    mockQuery.mockResolvedValueOnce([{ date: '2026-12-18', count: 500, amountCents: 50000 }])
    mockQuery.mockResolvedValueOnce([
      { id: 'o_1', productPriceCents: 10000, productPrice: '100.00' },
    ])

    const result = await getOrdersPaginated({ received: true, groupBy: 'receivedDay', page: 1, pageSize: 7 })

    expect(result.days?.[0].hasMore).toBe(true)
    expect(result.days?.[0].count).toBe(500)
    expect(result.days?.[0].orders).toHaveLength(1)
  })

  it('无已收单数据时不查天摘要，直接返回空分组', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 0 })
    mockQueryOne.mockResolvedValueOnce({ totalDays: 0 })

    const result = await getOrdersPaginated({ received: true, groupBy: 'receivedDay', page: 1, pageSize: 7 })

    expect(result).toEqual({ list: [], total: 0, days: [], totalDays: 0 })
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('groupBy=receivedDay 但 received 不为 true 时按普通分页返回，不产生 days', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 0 })

    const result = await getOrdersPaginated({ userId: 'u_1', groupBy: 'receivedDay', page: 1, pageSize: 10 })

    expect(result.days).toBeUndefined()
    expect(String(mockQueryOne.mock.calls[0][0])).not.toContain('DATE_FORMAT')
  })

  it('orderBy=receivedAt 时按收单时间倒序（导出与列表同序）', async () => {
    mockQueryOne.mockResolvedValueOnce({ total: 1 })
    mockQuery.mockResolvedValueOnce([{ id: 'o_1', productPriceCents: 10000, productPrice: '100.00' }])

    await getOrdersPaginated({ received: true, orderBy: 'receivedAt', page: 1, pageSize: 100 })

    const listSql = String(mockQuery.mock.calls[0][0])
    expect(listSql).toContain('(SELECT r.markedAt FROM daily_order_receipts r WHERE r.orderId = orders.id) DESC, id DESC')
  })
})
