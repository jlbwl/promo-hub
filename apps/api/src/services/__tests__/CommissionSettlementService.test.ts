import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  markOrderReceivedTx: vi.fn(),
  markSettlementPaidTx: vi.fn(),
  reverseSettlementTx: vi.fn(),
  offsetSettlementTx: vi.fn(),
  cancelPrepaySettlementTx: vi.fn(),
  restorePrepaySettlementTx: vi.fn(),
  listCommissionSettlements: vi.fn(),
  readPrepayRefundTasks: vi.fn(),
  registerPrepayRefundTx: vi.fn(),
  readCommissionSettlementDetailData: vi.fn(),
  readCommissionSettlementReport: vi.fn(),
  insertCommissionVoucher: vi.fn(),
  readCommissionVoucherById: vi.fn(),
  readCommissionOperationsBySettlementIds: vi.fn(),
  readCommissionSettlementsByOrderId: vi.fn(),
  readCommissionSnapshotByOrderId: vi.fn(),
  readCommissionSummariesByOrderIds: vi.fn(),
  derivePrepayState: vi.fn(() => 'pending'),
}))

vi.mock('../../data/index.js', () => dataMocks)
// 通知派发是打款成功后的旁路动作：单测不落库，只验证资金结果
vi.mock('../NotificationService.js', () => ({
  queueSettlementPaidNotifications: vi.fn(),
  queueTeamTailPaidNotifications: vi.fn(),
}))
vi.mock('../../data/utils.js', () => ({
  formatMySQLDateTime: (value: string | Date) => {
    const date = new Date(value)
    return Number.isNaN(date.getTime())
      ? null
      : date.toISOString().slice(0, 19).replace('T', ' ')
  },
}))

import { commissionSettlementService } from '../CommissionSettlementService.js'

const actor = {
  id: 'a1',
  name: '管理员甲',
  role: 'admin',
  ip: '127.0.0.1',
  userAgent: 'vitest',
}

describe('CommissionSettlementService 预付款应退款', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('列表返回退款任务并透传分页', async () => {
    dataMocks.readPrepayRefundTasks.mockResolvedValue({
      list: [
        {
          id: 'prt_1',
          orderId: 'o1',
          settlementId: 'cs_1',
          amountCents: 5970,
          status: 'pending',
          reason: '推广无效',
          source: 'review_reject',
          refundId: '',
          refundNo: '',
          handledBy: '',
          handledAt: null,
          createdBy: 'm1',
          createdAt: '2026-11-21 10:00:00',
          payeeName: '张三',
          payeePhone: '13400000000',
          payeeAccount: '6222000011112222',
          productName: '产品A',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    })

    const result = await commissionSettlementService.listPrepayRefunds({
      status: 'pending',
      page: 1,
      pageSize: 20,
    })

    expect(dataMocks.readPrepayRefundTasks).toHaveBeenCalledWith({
      status: 'pending',
      page: 1,
      pageSize: 20,
    })
    expect(result.list[0]).toMatchObject({
      id: 'prt_1',
      amountCents: 5970,
      status: 'pending',
      payeeName: '张三',
    })
  })

  it('登记退款成功返回已核销任务', async () => {
    dataMocks.registerPrepayRefundTx.mockResolvedValue({
      ok: true,
      refundId: 'orf_1',
      task: {
        id: 'prt_1',
        orderId: 'o1',
        settlementId: 'cs_1',
        amountCents: 5970,
        status: 'refunded',
        reason: '推广无效',
        source: 'review_reject',
        refundId: 'orf_1',
        refundNo: 'R20261121001',
        handledBy: '管理员甲',
        handledAt: '2026-11-21 12:00:00',
        createdBy: 'm1',
        createdAt: '2026-11-21 10:00:00',
      },
    })

    const result = await commissionSettlementService.registerPrepayRefund(
      'prt_1',
      { refundNo: 'R20261121001', refundedAt: '2026-11-21', remark: '' },
      actor
    )

    expect(dataMocks.registerPrepayRefundTx).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'prt_1',
        refundNo: 'R20261121001',
        refundedAt: '2026-11-21',
        adminId: 'a1',
      })
    )
    expect(result).toMatchObject({ status: 'refunded', refundNo: 'R20261121001' })
  })

  it('重复核销与退款单号重复映射为 409', async () => {
    dataMocks.registerPrepayRefundTx.mockResolvedValueOnce({
      ok: false,
      reason: 'ALREADY_REFUNDED',
    })
    await expect(
      commissionSettlementService.registerPrepayRefund(
        'prt_1',
        { refundNo: 'R1', refundedAt: '2026-11-21', remark: '' },
        actor
      )
    ).rejects.toMatchObject({ statusCode: 409 })

    dataMocks.registerPrepayRefundTx.mockResolvedValueOnce({
      ok: false,
      reason: 'REFUND_NO_EXISTS',
    })
    await expect(
      commissionSettlementService.registerPrepayRefund(
        'prt_1',
        { refundNo: 'R1', refundedAt: '2026-11-21', remark: '' },
        actor
      )
    ).rejects.toMatchObject({ statusCode: 409 })
  })
})

describe('CommissionSettlementService.markSettlementPaid', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('成功时返回打款与结算状态', async () => {
    dataMocks.markSettlementPaidTx.mockResolvedValue({
      ok: true,
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'paid',
      paidAt: '2026-11-21 12:00:00',
      settled: true,
    })

    const result = await commissionSettlementService.markSettlementPaid(
      'cs_1',
      { remark: ' 流水号 123 ', voucherId: '' },
      actor
    )

    expect(dataMocks.markSettlementPaidTx).toHaveBeenCalledWith({
      settlementId: 'cs_1',
      voucherId: '',
      remark: '流水号 123',
      adminId: 'a1',
      adminName: '管理员甲',
      operatorRole: 'admin',
      ip: '127.0.0.1',
      userAgent: 'vitest',
    })
    expect(result).toMatchObject({ status: 'paid', settled: true })
  })

  it('重复打款映射为 409', async () => {
    dataMocks.markSettlementPaidTx.mockResolvedValue({ ok: false, reason: 'ALREADY_PAID' })

    await expect(
      commissionSettlementService.markSettlementPaid('cs_1', {}, actor)
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('重复') })
  })

  it('已作废预付打款映射为 409', async () => {
    dataMocks.markSettlementPaidTx.mockResolvedValue({
      ok: false,
      reason: 'SETTLEMENT_CANCELED',
    })

    await expect(
      commissionSettlementService.markSettlementPaid('cs_1', {}, actor)
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('作废') })
  })

  it('凭证不属于结算单映射为 400', async () => {
    dataMocks.markSettlementPaidTx.mockResolvedValue({ ok: false, reason: 'VOUCHER_NOT_FOUND' })

    await expect(
      commissionSettlementService.markSettlementPaid('cs_1', { voucherId: 'csv_x' }, actor)
    ).rejects.toMatchObject({ statusCode: 400 })
  })
})

describe('CommissionSettlementService.cancelPrepay / restorePrepay', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('已打款预付不允许作废，映射为 409', async () => {
    dataMocks.cancelPrepaySettlementTx.mockResolvedValue({
      ok: false,
      reason: 'ALREADY_PAID',
    })

    await expect(
      commissionSettlementService.cancelPrepay('cs_1', '', actor)
    ).rejects.toMatchObject({ statusCode: 409 })
  })

  it('订单已完成时作废映射为 409', async () => {
    dataMocks.cancelPrepaySettlementTx.mockResolvedValue({
      ok: false,
      reason: 'ORDER_COMPLETED',
    })

    await expect(
      commissionSettlementService.cancelPrepay('cs_1', '', actor)
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('确认完成') })
  })

  it('恢复成功返回待打款状态', async () => {
    dataMocks.restorePrepaySettlementTx.mockResolvedValue({
      ok: true,
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'pending',
      changed: true,
    })

    const result = await commissionSettlementService.restorePrepay('cs_1', '', actor)

    expect(result).toMatchObject({ status: 'pending', changed: true })
  })
})

describe('CommissionSettlementService.reverseSettlement / offsetSettlement', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('退款冲正校验并规范化输入', async () => {
    dataMocks.reverseSettlementTx.mockResolvedValue({
      ok: true,
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'reversed',
      reversalSettlementId: 'cs_rev_1',
      refundId: 'orf_1',
      refundNo: 'rf_1',
    })

    const result = await commissionSettlementService.reverseSettlement(
      'cs_1',
      {
        refundNo: ' rf_1 ',
        amountCents: 8800,
        refundedAt: '2026-11-21T12:00:00.000Z',
        remark: ' 客户取消 ',
      },
      actor
    )

    expect(dataMocks.reverseSettlementTx).toHaveBeenCalledWith(
      expect.objectContaining({
        settlementId: 'cs_1',
        refundNo: 'rf_1',
        amountCents: 8800,
        refundedAt: '2026-11-21 12:00:00',
        remark: '客户取消',
      })
    )
    expect(result).toMatchObject({ status: 'reversed', refundId: 'orf_1' })
  })

  it('待打款尾款退款作废结果透传', async () => {
    dataMocks.reverseSettlementTx.mockResolvedValue({
      ok: true,
      settlementId: 'cs_tail',
      orderId: 'o1',
      status: 'canceled',
      reversalSettlementId: null,
      refundId: 'orf_tail',
      refundNo: 'rf_tail',
    })

    const result = await commissionSettlementService.reverseSettlement(
      'cs_tail',
      { refundNo: 'rf_tail', amountCents: 8800, refundedAt: '2026-11-21 12:00:00' },
      actor
    )

    expect(result).toMatchObject({
      settlementId: 'cs_tail',
      status: 'canceled',
      reversalSettlementId: null,
      refundId: 'orf_tail',
    })
  })

  it('不可退款状态提示包含待打款尾款边界', async () => {
    dataMocks.reverseSettlementTx.mockResolvedValue({ ok: false, reason: 'SETTLEMENT_NOT_PAID' })

    await expect(
      commissionSettlementService.reverseSettlement(
        'cs_1',
        { refundNo: 'rf_1', amountCents: 100, refundedAt: '2026-11-21 12:00:00' },
        actor
      )
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('待打款尾款') })
  })

  it('非法退款金额不会进入数据层', async () => {
    await expect(
      commissionSettlementService.reverseSettlement(
        'cs_1',
        { refundNo: 'rf_1', amountCents: 0, refundedAt: '2026-11-21 12:00:00' },
        actor
      )
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(dataMocks.reverseSettlementTx).not.toHaveBeenCalled()
  })

  it('重复退款单号映射为 409', async () => {
    dataMocks.reverseSettlementTx.mockResolvedValue({ ok: false, reason: 'REFUND_NO_EXISTS' })
    await expect(
      commissionSettlementService.reverseSettlement(
        'cs_1',
        { refundNo: 'rf_1', amountCents: 100, refundedAt: '2026-11-21 12:00:00' },
        actor
      )
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('退款单号') })
  })

  it('人工抵扣成功返回关联欠款订单', async () => {
    dataMocks.offsetSettlementTx.mockResolvedValue({
      ok: true,
      settlementId: 'cs_1',
      orderId: 'o1',
      status: 'offset',
      reversalSettlementId: 'cs_rev_1',
      offsetOrderId: 'o_debt',
    })

    const result = await commissionSettlementService.offsetSettlement(
      'cs_1',
      { offsetOrderId: ' o_debt ', remark: ' 抵扣 ' },
      actor
    )
    expect(dataMocks.offsetSettlementTx).toHaveBeenCalledWith(
      expect.objectContaining({ offsetOrderId: 'o_debt', remark: '抵扣' })
    )
    expect(result).toMatchObject({ status: 'offset', offsetOrderId: 'o_debt' })
  })

  it('欠款订单无退款登记映射为 409', async () => {
    dataMocks.offsetSettlementTx.mockResolvedValue({
      ok: false,
      reason: 'OFFSET_ORDER_REFUND_MISSING',
    })
    await expect(
      commissionSettlementService.offsetSettlement('cs_1', { offsetOrderId: 'o_debt' }, actor)
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('退款') })
  })

  it('抵扣金额超过剩余退款映射为 409', async () => {
    dataMocks.offsetSettlementTx.mockResolvedValue({
      ok: false,
      reason: 'OFFSET_AMOUNT_EXCEEDS_REFUND',
    })
    await expect(
      commissionSettlementService.offsetSettlement('cs_1', { offsetOrderId: 'o_debt' }, actor)
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('剩余可抵金额') })
  })
})

describe('CommissionSettlementService.getSettlementDetail M5 详情', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('返回冲正流水与退款记录', async () => {
    dataMocks.readCommissionSettlementDetailData.mockResolvedValue({
      settlement: {
        id: 'cs_1',
        orderId: 'o1',
        settleStage: 'prepay',
        amountCents: 5970,
        productNameSnapshot: '产品A',
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '13400000000',
        payeeAccountSnapshot: '6222',
        idempotencyKey: 'prepay:o1',
        createdBy: 'a1',
        createdAt: '2026-11-21T10:00:00.000Z',
      },
      status: 'reversed',
      paidAt: '2026-11-21 11:00:00',
      paidByName: '管理员甲',
      order: null,
      snapshot: null,
      operations: [],
      vouchers: [],
      reversals: [
        {
          id: 'cs_rev_1',
          amountCents: -5970,
          direction: -1,
          reversalOfId: 'cs_1',
          offsetOrderId: '',
          idempotencyKey: 'reversal:rf_1',
          createdBy: 'a1',
          createdAt: '2026-11-21T12:00:00.000Z',
        },
      ],
      refunds: [
        {
          id: 'orf_1',
          orderId: 'o1',
          refundNo: 'rf_1',
          amountCents: 9900,
          refundedAt: '2026-11-21T11:30:00.000Z',
          source: 'manual',
          remark: '客户取消',
          createdBy: 'a1',
          createdAt: '2026-11-21T12:00:00.000Z',
        },
      ],
    })

    const detail = await commissionSettlementService.getSettlementDetail('cs_1')
    expect(detail.status).toBe('reversed')
    expect(detail.reversals[0]).toMatchObject({
      settlementId: 'cs_rev_1',
      amountCents: -5970,
      reversalOfId: 'cs_1',
    })
    expect(detail.refunds[0]).toMatchObject({ refundNo: 'rf_1', amountCents: 9900 })
  })
})

describe('CommissionSettlementService.getSettlementReport M6 净额报表', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('透传筛选条件并返回净额报表', async () => {
    const report = {
      summary: {
        stage: 'all',
        settlementCount: 3,
        totalAmountCents: 20000,
        paidAmountCents: 12000,
        pendingAmountCents: 3000,
        canceledAmountCents: 0,
        reversedAmountCents: 2000,
        offsetAmountCents: 3000,
        netPaidAmountCents: 7000,
      },
      byStage: [],
      refunds: { count: 1, amountCents: 5000 },
    }
    dataMocks.readCommissionSettlementReport.mockResolvedValue(report)

    const filters = { stage: 'prepay', keyword: '张三', startDate: '2026-11-01', endDate: '2026-11-30' }
    const result = await commissionSettlementService.getSettlementReport(filters)

    expect(dataMocks.readCommissionSettlementReport).toHaveBeenCalledWith(filters)
    expect(result).toBe(report)
  })
})
