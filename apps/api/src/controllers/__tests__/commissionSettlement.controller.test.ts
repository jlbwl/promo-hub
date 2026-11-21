import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

vi.mock('../../data/index.js', () => ({
  readAdminById: vi.fn(),
}))

vi.mock('../../services/index.js', () => ({
  commissionSettlementService: {
    listSettlements: vi.fn(),
    getSettlementDetail: vi.fn(),
    getSettlementReport: vi.fn(),
    markSettlementPaid: vi.fn(),
    reverseSettlement: vi.fn(),
    offsetSettlement: vi.fn(),
    cancelPrepay: vi.fn(),
    restorePrepay: vi.fn(),
    uploadSettlementVoucher: vi.fn(),
    getVoucherForDownload: vi.fn(),
  },
}))

vi.mock('../../utils/auditLog.js', () => ({
  logAdminOperation: vi.fn(),
}))

vi.mock('../../utils/settlementVoucherStorage.js', () => ({
  resolveSettlementVoucherPath: vi.fn(() => ''),
}))

import { readAdminById } from '../../data/index.js'
import { commissionSettlementService } from '../../services/index.js'
import { logAdminOperation } from '../../utils/auditLog.js'
import {
  listCommissionSettlements,
  getCommissionSettlementReport,
  markCommissionSettlementPaid,
  reverseCommissionSettlement,
  offsetCommissionSettlement,
} from '../commissionSettlement.controller.js'

const makeReq = (
  options: { body?: Record<string, unknown>; params?: Record<string, string>; query?: Record<string, unknown> } = {}
): Request =>
  ({
    query: options.query || {},
    body: options.body || {},
    params: options.params || {},
    user: { id: 'a1', role: 'admin' },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'vitest' },
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
  }) as unknown as Response

const jsonPayload = (res: Response) =>
  vi.mocked(res.json).mock.calls[0][0] as {
    code: number
    message: string
    data: unknown
  }

describe('commissionSettlement.controller', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readAdminById).mockResolvedValue({ id: 'a1', name: '管理员甲' } as never)
  })

  it('列表返回分页结构', async () => {
    vi.mocked(commissionSettlementService.listSettlements).mockResolvedValue({
      list: [
        {
          settlementId: 'cs_1',
          orderId: 'o1',
          settleStage: 'prepay',
          amountCents: 5970,
          status: 'pending',
          productNameSnapshot: '产品A',
          payeeNameSnapshot: '张三',
          payeePhoneSnapshot: '13400000000',
          payeeAccountSnapshot: '6222',
          orderStatus: 'approved',
          orderCompletedAt: '',
          createdAt: '2026-11-21 10:00:00',
          paidAt: '',
          paidByName: '',
          voucherCount: 0,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    const res = makeRes()
    await listCommissionSettlements(
      makeReq({ query: { stage: 'prepay', status: 'pending', page: '1', pageSize: '20' } }),
      res
    )

    expect(commissionSettlementService.listSettlements).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'prepay', status: 'pending', page: 1, pageSize: 20 })
    )
    expect(jsonPayload(res)).toMatchObject({
      data: { total: 1, page: 1, pageSize: 20, totalPages: 1 },
    })
  })

  it('报表接口透传阶段与关键词，忽略非法日期', async () => {
    const report = {
      summary: {
        stage: 'all',
        settlementCount: 2,
        totalAmountCents: 10000,
        paidAmountCents: 6000,
        pendingAmountCents: 4000,
        canceledAmountCents: 0,
        reversedAmountCents: 0,
        offsetAmountCents: 0,
        netPaidAmountCents: 6000,
      },
      byStage: [],
      refunds: { count: 1, amountCents: 2000 },
    }
    vi.mocked(commissionSettlementService.getSettlementReport).mockResolvedValue(report)

    const res = makeRes()
    await getCommissionSettlementReport(
      makeReq({
        query: {
          stage: 'prepay',
          keyword: ' 张三 ',
          startDate: '2026-11-01',
          endDate: '2026/11/30',
        },
      }),
      res
    )

    expect(commissionSettlementService.getSettlementReport).toHaveBeenCalledWith({
      stage: 'prepay',
      keyword: '张三',
      startDate: '2026-11-01',
      endDate: undefined,
    })
    expect(jsonPayload(res)).toMatchObject({ data: report })
  })

  it('缺少结算单号返回 400', async () => {
    const res = makeRes()
    await markCommissionSettlementPaid(makeReq({ params: {}, body: {} }), res)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(commissionSettlementService.markSettlementPaid).not.toHaveBeenCalled()
  })

  it('标记打款成功并写入操作日志', async () => {
    vi.mocked(commissionSettlementService.markSettlementPaid).mockResolvedValue({
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'paid',
      paidAt: '2026-11-21 12:00:00',
      settled: true,
    })

    const res = makeRes()
    await markCommissionSettlementPaid(
      makeReq({
        params: { id: 'cs_1' },
        body: { remark: '流水号 123', voucherId: 'csv_1' },
      }),
      res
    )

    expect(commissionSettlementService.markSettlementPaid).toHaveBeenCalledWith(
      'cs_1',
      { remark: '流水号 123', voucherId: 'csv_1' },
      expect.objectContaining({ id: 'a1', name: '管理员甲', role: 'admin' })
    )
    expect(logAdminOperation).toHaveBeenCalled()
    expect(jsonPayload(res)).toMatchObject({
      data: { settlementId: 'cs_1', status: 'paid', settled: true },
    })
  })

  it('退款冲正成功并写入操作日志', async () => {
    vi.mocked(commissionSettlementService.reverseSettlement).mockResolvedValue({
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'reversed',
      reversalSettlementId: 'cs_rev_1',
      refundId: 'orf_1',
      refundNo: 'rf_1',
    })
    const res = makeRes()
    await reverseCommissionSettlement(
      makeReq({
        params: { id: 'cs_1' },
        body: {
          refundNo: 'rf_1',
          amountCents: 8800,
          refundedAt: '2026-11-21 12:00:00',
          remark: '客户取消',
        },
      }),
      res
    )

    expect(commissionSettlementService.reverseSettlement).toHaveBeenCalledWith(
      'cs_1',
      {
        refundNo: 'rf_1',
        amountCents: 8800,
        refundedAt: '2026-11-21 12:00:00',
        remark: '客户取消',
      },
      expect.objectContaining({ id: 'a1', name: '管理员甲' })
    )
    expect(logAdminOperation).toHaveBeenCalled()
    expect(jsonPayload(res)).toMatchObject({ data: { status: 'reversed', refundNo: 'rf_1' } })
  })

  it('待打款尾款退款作废成功并写入对应操作日志', async () => {
    vi.mocked(commissionSettlementService.reverseSettlement).mockResolvedValue({
      settlementId: 'cs_tail',
      orderId: 'o1',
      status: 'canceled',
      reversalSettlementId: null,
      refundId: 'orf_tail',
      refundNo: 'rf_tail',
    })
    const res = makeRes()

    await reverseCommissionSettlement(
      makeReq({
        params: { id: 'cs_tail' },
        body: {
          refundNo: 'rf_tail',
          amountCents: 8800,
          refundedAt: '2026-11-21 12:00:00',
        },
      }),
      res
    )

    expect(logAdminOperation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ detail: expect.stringContaining('退款作废待打款尾款') })
    )
    expect(jsonPayload(res)).toMatchObject({
      message: '退款已登记，待打款尾款已作废',
      data: { status: 'canceled', reversalSettlementId: null, refundNo: 'rf_tail' },
    })
  })

  it('人工抵扣成功并写入操作日志', async () => {
    vi.mocked(commissionSettlementService.offsetSettlement).mockResolvedValue({
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'offset',
      reversalSettlementId: 'cs_rev_1',
      offsetOrderId: 'o_debt',
    })
    const res = makeRes()
    await offsetCommissionSettlement(
      makeReq({
        params: { id: 'cs_1' },
        body: { offsetOrderId: 'o_debt', remark: '抵扣历史退款' },
      }),
      res
    )

    expect(commissionSettlementService.offsetSettlement).toHaveBeenCalledWith(
      'cs_1',
      { offsetOrderId: 'o_debt', remark: '抵扣历史退款' },
      expect.objectContaining({ id: 'a1', name: '管理员甲' })
    )
    expect(logAdminOperation).toHaveBeenCalled()
    expect(jsonPayload(res)).toMatchObject({
      data: { status: 'offset', offsetOrderId: 'o_debt' },
    })
  })
})
