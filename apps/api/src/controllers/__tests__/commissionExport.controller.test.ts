import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../data/index.js', () => ({
  readManagers: vi.fn(),
  readOrdersForExport: vi.fn(),
  readOrderReceiptsByOrderIds: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  commissionSettlementService: { getOrderSummaries: vi.fn() },
}))

import { readManagers, readOrdersForExport, readOrderReceiptsByOrderIds } from '../../data/index.js'
import { commissionSettlementService } from '../../services/index.js'
import { exportCommissionOrders } from '../commissionExport.controller.js'

const makeRes = () => {
  const chunks: string[] = []
  const headers: Record<string, string> = {}
  const status = vi.fn().mockReturnThis()
  const setHeader = vi.fn((key: string, value: string) => {
    headers[key] = value
  })
  const write = vi.fn((chunk: string) => {
    chunks.push(chunk)
    return true
  })
  const end = vi.fn()
  const json = vi.fn()
  const res = { status, setHeader, write, end, json } as unknown as Response
  return { res, chunks, headers, end, json }
}

const baseOrder = {
  id: 'order_1',
  userId: 'u_1',
  managerId: 'm_1',
  productName: '测试产品',
  optionLabel: '证券',
  fundAccount: '6222****8888',
  userName: '张三',
  userPhone: '13812345678',
  teamName: '',
  status: 'settled',
  productPrice: 128.5,
  createdAt: '2026-11-01T01:00:00.000Z',
  reviewedAt: '2026-11-02T02:00:00.000Z',
  completedAt: '2026-11-03T03:00:00.000Z',
  settledAt: '2026-11-04T04:00:00.000Z',
  rejectReason: '',
} as never

describe('exportCommissionOrders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readManagers).mockResolvedValue([
      { id: 'm_1', teamName: '渠道一', name: '经理甲', username: 'manager1' },
    ] as never)
    vi.mocked(readOrderReceiptsByOrderIds).mockResolvedValue(new Map([
      ['order_1', { orderId: 'order_1', markedAt: '2026-11-05T05:00:00.000Z' }],
    ]) as never)
    vi.mocked(commissionSettlementService.getOrderSummaries).mockResolvedValue(new Map([
      ['order_1', {
        prepay: { settlementId: 's_1', amountCents: 10000, status: 'paid' },
        tail: { settlementId: 's_2', amountCents: 5000, status: 'pending' },
        settled: false,
        prepayRatio: 30,
      }],
    ]) as never)
  })

  it('流式导出全部佣金数据：表头、脱敏、阶段金额与状态映射正确', async () => {
    vi.mocked(readOrdersForExport)
      .mockResolvedValueOnce([
        { ...baseOrder, userTeamName: '兜底团队' },
        {
          ...baseOrder,
          id: 'order_2',
          status: 'rejected',
          productPrice: 99,
          rejectReason: '资料不全',
          remark: '子任务A',
        },
      ] as never)
      .mockResolvedValueOnce([])

    const { res, chunks, headers, end, json } = makeRes()
    await exportCommissionOrders({ query: {} } as unknown as Request, res)

    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8')
    expect(headers['Content-Disposition']).toContain('attachment; filename="commission-orders-')
    expect(chunks[0]).toBe('\uFEFF')

    const csv = chunks.join('')
    expect(csv).toContain('"订单ID","归属用户ID","产品名称","规格","资金账号","备注","渠道名称","团队名称","客户姓名","手机号","推广费(元)","渠道价(元)","订单状态","已收单","预付金额(元)","预付状态","尾款金额(元)","尾款状态","佣金合计(元)","审核结果","驳回理由","做单时间","审核时间","完成时间","发放时间"')
    // 券商备注（orders.remark）随订单落盘，无备注时留空
    expect(csv).toContain('"证券","6222****8888","子任务A","渠道一"')
    expect(csv).toContain('"证券","6222****8888","","渠道一"')
    // 团队名缺失时用 users.teamName 兜底，渠道名取经理团队名
    expect(csv).toContain('"渠道一","兜底团队"')
    // 手机号脱敏，原始号码不落盘
    expect(csv).toContain('"138****5678"')
    expect(csv).not.toContain('13812345678')
    // 佣金阶段金额（分转元）与状态文案
    expect(csv).toContain('"100.00","已打款","50.00","待打款","150.00"')
    // 驳回单推广费按 0、渠道价留空（历史订单无渠道价），审核结果取驳回原因
    expect(csv).toContain('"0.00","","已驳回","否"')
    expect(csv).toContain('"资料不全"')
    // 已收单标记来自收单表
    expect(csv).toContain('"已发放","是"')

    // 首批不足 200 条即结束，不再请求下一批
    expect(vi.mocked(readOrdersForExport)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(readOrdersForExport).mock.calls[0][0]).toBeUndefined()
    // 未传筛选参数时按全部有效订单导出，每批 200 条
    expect(vi.mocked(readOrdersForExport).mock.calls[0][1]).toBe(200)
    expect(vi.mocked(readOrdersForExport).mock.calls[0][2]).toEqual({
      managerId: undefined,
      teamName: undefined,
      status: undefined,
      keyword: undefined,
      reviewedStartDate: undefined,
      reviewedEndDate: undefined,
    })
    expect(end).toHaveBeenCalledTimes(1)
    expect(json).not.toHaveBeenCalled()
  })

  it('按页面筛选参数导出：状态按白名单收敛，非法日期忽略', async () => {
    vi.mocked(readOrdersForExport).mockResolvedValue([])

    const { res, end } = makeRes()
    await exportCommissionOrders({
      query: {
        managerId: 'm_1',
        teamName: '团队A',
        status: 'pending,unknown,settled,pending',
        keyword: ' 平安 ',
        reviewedStartDate: '2026-11-01',
        reviewedEndDate: '2026-02-30',
      },
    } as unknown as Request, res)

    expect(vi.mocked(readOrdersForExport).mock.calls[0][2]).toEqual({
      managerId: 'm_1',
      teamName: '团队A',
      status: 'pending,settled',
      keyword: '平安',
      reviewedStartDate: '2026-11-01',
      reviewedEndDate: undefined,
    })
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('无数据时仍返回带 BOM 的表头，不报错', async () => {
    vi.mocked(readOrdersForExport).mockResolvedValue([])

    const { res, chunks, end, json } = makeRes()
    await exportCommissionOrders({ query: {} } as unknown as Request, res)

    expect(chunks[0]).toBe('\uFEFF')
    expect(chunks.join('')).toContain('"订单ID"')
    expect(end).toHaveBeenCalledTimes(1)
    expect(json).not.toHaveBeenCalled()
  })

  it('读取渠道列表失败时返回 500，不写 CSV 响应头', async () => {
    vi.mocked(readManagers).mockRejectedValue(new Error('db down'))

    const { res, chunks, end, json } = makeRes()
    await exportCommissionOrders({ query: {} } as unknown as Request, res)

    expect(json).toHaveBeenCalled()
    expect(chunks).toHaveLength(0)
    expect(end).not.toHaveBeenCalled()
  })
})
