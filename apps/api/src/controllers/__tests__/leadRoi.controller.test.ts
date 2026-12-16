import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../data/leadRoi.js', () => ({
  // 控制器用 addDays 生成默认区间，mock 中保留与真实实现一致的 UTC 日期加减
  addDays: (dateKey: string, days: number): string => {
    const [year, month, day] = dateKey.split('-').map(Number)
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
  },
  aggregateLeadsByChannel: vi.fn(),
  aggregateLeadsByCampaign: vi.fn(),
  aggregateLeadsDaily: vi.fn(),
  listRecentLeads: vi.fn(),
}))

import {
  aggregateLeadsByCampaign,
  aggregateLeadsByChannel,
  aggregateLeadsDaily,
  listRecentLeads,
} from '../../data/leadRoi.js'
import { getLeadRoiSummary, listLeadRoiLeads, maskLeadId } from '../leadRoi.controller.js'

const makeReq = (query: Record<string, unknown> = {}): Request =>
  ({ query }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

interface RoiResponseData {
  range: { from: string; to: string; days: number }
  filters: { channel: string; campaignId: string }
  totals: {
    leads: number
    firstTouchLeads: number
    registered: number
    conversionRate: number
    revoked: number
  }
  byChannel: Array<{ channel: string; conversionRate: number }>
  dailyTrend: Array<Record<string, unknown>>
  list?: Array<Record<string, unknown>>
  total?: number
  page?: number
  pageSize?: number
}

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as {
    code: number
    message: string
    data: RoiResponseData
  }

describe('AI 获客渠道 ROI 聚合接口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 固定到北京时间 2026-12-16（UTC 04:00），默认区间应回落到 2026-11-17 ~ 2026-12-16
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T04:00:00.000Z'))
    vi.mocked(aggregateLeadsByChannel).mockResolvedValue([])
    vi.mocked(aggregateLeadsByCampaign).mockResolvedValue([])
    vi.mocked(aggregateLeadsDaily).mockResolvedValue([])
    vi.mocked(listRecentLeads).mockResolvedValue({ list: [], total: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('默认时间范围为近 30 天（含今天），且不传渠道条件', async () => {
    const res = makeRes()

    await getLeadRoiSummary(makeReq(), res)

    expect(aggregateLeadsByChannel).toHaveBeenCalledWith({
      from: '2026-11-17',
      to: '2026-12-16',
      channel: undefined,
      campaignId: undefined,
    })
    expect(jsonPayload(res).data.range).toEqual({
      from: '2026-11-17',
      to: '2026-12-16',
      days: 30,
    })
  })

  it('按 channel 聚合：留资 / 首触 / 注册 / 转化率 / 撤回口径正确', async () => {
    vi.mocked(aggregateLeadsByChannel).mockResolvedValue([
      { channel: 'douyin', campaignId: '', leads: 4, firstTouchLeads: 3, registered: 2, revoked: 1 },
      { channel: 'xiaohongshu', campaignId: '', leads: 2, firstTouchLeads: 1, registered: 0, revoked: 2 },
    ])
    const res = makeRes()

    await getLeadRoiSummary(makeReq({ from: '2026-12-01', to: '2026-12-02' }), res)

    const data = jsonPayload(res).data
    // 总计由分渠道汇总：有效留资 6、首触 4、注册 2、撤回 3
    expect(data.totals).toEqual({
      leads: 6,
      firstTouchLeads: 4,
      registered: 2,
      revoked: 3,
      conversionRate: 33.33,
    })
    expect(data.byChannel[0]).toMatchObject({ channel: 'douyin', conversionRate: 50 })
    expect(data.byChannel[1]).toMatchObject({ channel: 'xiaohongshu', conversionRate: 0 })
    // 已撤回不计入有效留资：总计 6 = 4 + 2，撤回单独一列
    expect(data.totals.leads).toBe(6)
  })

  it('按日趋势补齐缺失日期（区间内无线索的日期补 0）', async () => {
    vi.mocked(aggregateLeadsDaily).mockResolvedValue([
      { date: '2026-12-02', channel: 'douyin', leads: 2, firstTouchLeads: 1, registered: 1, revoked: 0 },
    ])
    const res = makeRes()

    await getLeadRoiSummary(makeReq({ from: '2026-12-01', to: '2026-12-03' }), res)

    expect(jsonPayload(res).data.dailyTrend).toEqual([
      { date: '2026-12-01', leads: 0, firstTouchLeads: 0, registered: 0, revoked: 0 },
      { date: '2026-12-02', leads: 2, firstTouchLeads: 1, registered: 1, revoked: 0 },
      { date: '2026-12-03', leads: 0, firstTouchLeads: 0, registered: 0, revoked: 0 },
    ])
  })

  it('channel / campaignId 筛选透传到 SQL 层', async () => {
    const res = makeRes()

    await getLeadRoiSummary(
      makeReq({ from: '2026-12-01', to: '2026-12-07', channel: 'douyin', campaignId: 'cmp-1' }),
      res
    )

    expect(aggregateLeadsByChannel).toHaveBeenCalledWith({
      from: '2026-12-01',
      to: '2026-12-07',
      channel: 'douyin',
      campaignId: 'cmp-1',
    })
    expect(jsonPayload(res).data.filters).toEqual({ channel: 'douyin', campaignId: 'cmp-1' })
  })

  it('非法时间范围直接 400，不发起聚合查询', async () => {
    await expect(
      getLeadRoiSummary(makeReq({ from: '2026-12-10', to: '2026-12-01' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      getLeadRoiSummary(makeReq({ from: '2026-13-01', to: '2026-12-31' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    await expect(
      getLeadRoiSummary(makeReq({ from: '2025-01-01', to: '2026-12-31' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(aggregateLeadsByChannel).not.toHaveBeenCalled()
  })

  it('线索列表：leadId 脱敏、手机号只回后四位、不含任何敏感字段', async () => {
    vi.mocked(listRecentLeads).mockResolvedValue({
      list: [
        {
          leadId: 'lead-1234567890abcdef',
          phoneTail: '1234',
          channel: 'douyin',
          campaignId: 'cmp-1',
          status: 'unverified',
          firstTouch: true,
          registered: false,
          createdAt: '2026-12-15 10:00:00',
        },
      ],
      total: 1,
    })
    const res = makeRes()

    await listLeadRoiLeads(makeReq({ from: '2026-12-01', to: '2026-12-16' }), res)

    const data = jsonPayload(res).data
    expect(data.list[0]).toEqual({
      leadId: 'lead****cdef',
      phoneTail: '1234',
      channel: 'douyin',
      campaignId: 'cmp-1',
      status: 'unverified',
      firstTouch: true,
      registered: false,
      createdAt: '2026-12-15 10:00:00',
    })
    const serialized = JSON.stringify(data)
    for (const forbidden of ['phoneHash', 'phoneEnc', 'consentIp', 'consentUserAgent', 'promoUserId']) {
      expect(serialized).not.toContain(forbidden)
    }
    // 完整 leadId 不得出现在响应中
    expect(serialized).not.toContain('lead-1234567890abcdef')
    expect(listRecentLeads).toHaveBeenCalledWith({
      from: '2026-12-01',
      to: '2026-12-16',
      channel: undefined,
      campaignId: undefined,
      page: 1,
      pageSize: 20,
    })
  })

  it('线索列表分页参数按上限截断', async () => {
    const res = makeRes()

    await listLeadRoiLeads(makeReq({ page: '3', pageSize: '999' }), res)

    expect(listRecentLeads).toHaveBeenCalledWith(expect.objectContaining({ page: 3, pageSize: 100 }))
    expect(jsonPayload(res).data).toMatchObject({ page: 3, pageSize: 100, total: 0 })
  })

  it('maskLeadId 对短 ID 不泄露任何字符', () => {
    expect(maskLeadId('abcd1234')).toBe('****')
    expect(maskLeadId('abcdefghijklmnop')).toBe('abcd****mnop')
  })
})
