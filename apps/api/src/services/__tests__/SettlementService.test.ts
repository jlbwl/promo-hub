import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  readManager: vi.fn(),
  readSettlementBatch: vi.fn(),
  readSettlementBatchByIdempotencyKey: vi.fn(),
  readSettlementItemsByBatch: vi.fn(),
  readSettlementItem: vi.fn(),
  readSettlementVouchersByBatch: vi.fn(),
  readSettlementVoucher: vi.fn(),
  readSettlementVoucherByHash: vi.fn(),
  readSettlementCandidates: vi.fn(),
  readOrdersForSettlement: vi.fn(),
  readCommissionsByOrderIds: vi.fn(),
  listSettlementBatches: vi.fn(),
  listSettlementItems: vi.fn(),
  listCommissionPaidBatches: vi.fn(),
  listCommissionPaidBatchItems: vi.fn(),
  commissionPaidBatchId: vi.fn(() => 'cpb_test'),
  createSettlementBatchTx: vi.fn(),
  registerSettlementFunding: vi.fn(),
  reviewSettlementFunding: vi.fn(),
  applySettlementItemPayment: vi.fn(),
  confirmSettlementItem: vi.fn(),
  cancelSettlementBatch: vi.fn(),
  insertSettlementVoucher: vi.fn(),
  getSettlementReconciliation: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import {
  SettlementService,
  computeCreateRequestHash,
  type CreateBatchInput,
} from '../SettlementService.js'

const manager = { id: 'm1', role: 'manager' as const }
const admin = { id: 'a1', role: 'admin' as const }

const approvedOrder = {
  id: 'o1',
  userId: 'u1',
  managerId: 'm1',
  productName: '产品A',
  optionLabel: '套餐1',
  productPrice: '99.50',
  userName: '张三',
  userPhone: '13800000000',
  teamName: '一队',
  fundAccount: 'alipay-acc-1',
  status: 'approved',
  payoutBatchId: null,
  reviewedAt: '2026-11-15 10:00:00',
  createdAt: '2026-11-15 09:00:00',
}

const batchRow = {
  id: 'b1',
  batchNo: 'ST20261115000001',
  managerId: 'm1',
  managerNameSnapshot: '一队',
  status: 'pending_funding',
  totalPayableCents: 9950,
  itemCount: 1,
  paidItemCount: 0,
  confirmedItemCount: 0,
  fundingAmountCents: null,
  fundingAccount: '',
  fundingVoucherNo: '',
  fundingRegisteredBy: '',
  fundingRegisteredAt: null,
  fundingConfirmedBy: null,
  fundingConfirmedAt: null,
  fundingReviewRemark: '',
  idempotencyKey: 'k1',
  requestHash: '',
  createdBy: 'm1',
  createdAt: '2026-11-15 10:00:00',
  updatedAt: '2026-11-15 10:00:00',
  completedAt: null,
  canceledAt: null,
  canceledBy: '',
  cancelReason: '',
  remark: '',
  accountingPeriod: null,
  isBackfill: 0,
  confirmedAt: null,
  approvalStatus: null,
  approvedBy: null,
  approvedAt: null,
}

function mockDetailReads(): void {
  dataMocks.readSettlementBatch.mockResolvedValue(batchRow)
  dataMocks.readSettlementItemsByBatch.mockResolvedValue([])
  dataMocks.readSettlementVouchersByBatch.mockResolvedValue([])
}

function mockEligibleOrders(): void {
  dataMocks.readOrdersForSettlement.mockResolvedValue([approvedOrder])
  dataMocks.readCommissionsByOrderIds.mockResolvedValue([
    { id: 'c1', orderId: 'o1', status: 'pending', amount: '99.50' },
  ])
  dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '张经理', teamName: '一队' })
}

describe('SettlementService', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
    mockDetailReads()
  })

  it('按订单 productPrice 生成整数分快照，忽略客户端金额', async () => {
    mockEligibleOrders()
    dataMocks.readSettlementBatchByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(batchRow)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: true,
      batchNo: 'ST20261115000001',
    })

    const input = {
      orderIds: ['o1'],
      remark: '',
      idempotencyKey: 'k1',
      totalAmountCents: 1,
      items: [{ payableAmountCents: 1 }],
    } as unknown as CreateBatchInput

    await service.createBatch(input, manager)

    expect(dataMocks.createSettlementBatchTx).toHaveBeenCalledTimes(1)
    const txInput = dataMocks.createSettlementBatchTx.mock.calls[0][0] as {
      totalPayableCents: number
      items: Array<{ payableAmountCents: number; grossAmountCents: number }>
    }
    expect(txInput.totalPayableCents).toBe(9950)
    expect(txInput.items[0].payableAmountCents).toBe(9950)
    expect(txInput.items[0].grossAmountCents).toBe(9950)
  })

  it('待发放且未入批的订单可以生成批次', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, status: 'pending_payment' },
    ])
    dataMocks.readCommissionsByOrderIds.mockResolvedValue([
      { id: 'c1', orderId: 'o1', status: 'pending', amount: '99.50' },
    ])
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '张经理', teamName: '一队' })
    dataMocks.readSettlementBatchByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(batchRow)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: true,
      batchNo: 'ST20261115000001',
    })

    await service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)

    expect(dataMocks.createSettlementBatchTx).toHaveBeenCalledTimes(1)
  })

  it('已结算订单不允许再入批', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, status: 'settled' },
    ])

    await expect(
      service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'ORDER_NOT_ELIGIBLE' },
    })
    expect(dataMocks.createSettlementBatchTx).not.toHaveBeenCalled()
  })

  it('已进入预付/尾款结算流程的订单不允许加入旧批次', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, hasCommissionSettlement: 1 },
    ])

    await expect(
      service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'ORDER_HAS_STAGED_SETTLEMENT' },
    })
    expect(dataMocks.createSettlementBatchTx).not.toHaveBeenCalled()
  })

  it('事务内复查发现已生成预付流水时报 409', async () => {
    mockEligibleOrders()
    dataMocks.readSettlementBatchByIdempotencyKey.mockResolvedValue(null)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: false,
      reason: 'ORDER_HAS_STAGED_SETTLEMENT',
      orderId: 'o1',
    })

    await expect(
      service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'ORDER_HAS_STAGED_SETTLEMENT', orderIds: ['o1'] },
    })
  })

  it('幂等键重复提交且请求一致时返回原批次，不重复创建', async () => {
    const hash = computeCreateRequestHash(['o1'], '')
    dataMocks.readSettlementBatchByIdempotencyKey.mockResolvedValue({
      ...batchRow,
      requestHash: hash,
    })

    const result = await service.createBatch(
      { orderIds: ['o1'], remark: '', idempotencyKey: 'k1' },
      manager
    )

    expect(result.replayed).toBe(true)
    expect(dataMocks.createSettlementBatchTx).not.toHaveBeenCalled()
  })

  it('幂等键相同但请求不同时报 409', async () => {
    dataMocks.readSettlementBatchByIdempotencyKey.mockResolvedValue({
      ...batchRow,
      requestHash: 'another-hash',
    })

    await expect(
      service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'IDEMPOTENCY_KEY_REUSED' },
    })
  })

  it('并发下订单已被其他批次占用时报 409，不产生重复入批', async () => {
    mockEligibleOrders()
    dataMocks.readSettlementBatchByIdempotencyKey.mockResolvedValue(null)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: false,
      reason: 'ORDER_ALREADY_IN_BATCH',
      orderId: 'o1',
    })

    await expect(
      service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'ORDER_ALREADY_IN_BATCH', orderIds: ['o1'] },
    })
  })

  it('经理访问其他经理的批次时按越权拒绝', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, managerId: 'm2' })

    await expect(service.getBatchDetail('b1', manager)).rejects.toMatchObject({
      statusCode: 403,
    })
  })

  it('部分打款累计到应付为止，超额直接拦截且不写库', async () => {
    const item = {
      id: 'i1',
      batchId: 'b1',
      orderId: 'o1',
      status: 'pending',
      active: 1,
      payableAmountCents: 10000,
      paidAmountCents: 6000,
    }
    dataMocks.readSettlementItem.mockResolvedValue(item)
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, status: 'funded' })

    await expect(
      service.payItem('i1', { amountCents: 5000 }, manager)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: {
        reason: 'OVERPAY',
        remainingAmountCents: 4000,
      },
    })
    expect(dataMocks.applySettlementItemPayment).not.toHaveBeenCalled()

    dataMocks.applySettlementItemPayment.mockResolvedValue({
      ok: true,
      item: { ...item, paidAmountCents: 10000, status: 'paid' },
    })

    const result = await service.payItem('i1', { amountCents: 4000 }, manager)
    expect(dataMocks.applySettlementItemPayment).toHaveBeenCalledWith(
      expect.objectContaining({ itemId: 'i1', amountCents: 4000 })
    )
    expect((result.item as { paidAmountCents: number }).paidAmountCents).toBe(10000)
  })

  it('仅管理员可确认到账与复核收款', async () => {
    dataMocks.readSettlementItem.mockResolvedValue({
      id: 'i1',
      batchId: 'b1',
      orderId: 'o1',
      status: 'paid',
      active: 1,
    })

    await expect(service.confirmItem('i1', manager)).rejects.toMatchObject({ statusCode: 403 })
    await expect(
      service.reviewFunding('b1', 'approve', '', manager)
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('取消批次返回释放订单数', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, status: 'funded' })
    dataMocks.cancelSettlementBatch.mockResolvedValue({ ok: true, releasedOrders: 2 })

    const result = await service.cancelBatch('b1', '重复批次', admin)

    expect(dataMocks.cancelSettlementBatch).toHaveBeenCalledWith('b1', 'a1', '重复批次')
    expect(result.releasedOrders).toBe(2)
    expect((result.batch as { status: string }).status).toBe('funded')
  })

  it('登记付款金额与应付总额不一致时报 409', async () => {
    await expect(
      service.registerFunding(
        'b1',
        { amount: '50.00', fundingAccount: '招商银行 ****1234' },
        manager
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      details: {
        reason: 'AMOUNT_MISMATCH',
        expectedAmountCents: 9950,
        actualAmountCents: 5000,
      },
    })
    expect(dataMocks.registerSettlementFunding).not.toHaveBeenCalled()
  })

  it('预付/尾款虚拟批次按来源实时聚合，仅管理员可见', async () => {
    dataMocks.listCommissionPaidBatches.mockResolvedValue({
      total: 1,
      list: [
        {
          payDate: '2026-11-22',
          settleStage: 'prepay',
          managerId: 'm1',
          managerNameSnapshot: '一队',
          teamName: '金卢比22',
          itemCount: '3',
          amountCents: '1980',
          paidAt: '2026-11-22 10:00:00',
          operatorNames: '管理员A',
        },
      ],
    })

    const result = (await service.listCommissionPaidBatches(
      { page: 1, pageSize: 20 },
      admin
    )) as { list: Array<Record<string, unknown>>; total: number }

    expect(result.total).toBe(1)
    expect(result.list[0]).toMatchObject({
      id: 'cpb_test',
      batchNo: '预付-20261122-金卢比22',
      source: 'commission',
      settleStage: 'prepay',
      settleStageText: '预付',
      status: 'paid',
      itemCount: 3,
      amountCents: 1980,
      totalPayableCents: 1980,
      operatorNames: ['管理员A'],
    })
    expect(dataMocks.listCommissionPaidBatches).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20 })
    )
  })

  it('经理不能访问平台应付聚合', async () => {
    await expect(
      service.listCommissionPaidBatches({ page: 1 }, manager)
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(dataMocks.listCommissionPaidBatches).not.toHaveBeenCalled()
  })

  it('虚拟批次明细拒绝非法类型', async () => {
    await expect(
      service.listCommissionPaidBatchItems(
        {
          payDate: '2026-11-22',
          settleStage: 'other',
          managerId: 'm1',
          teamName: '金卢比22',
        },
        admin
      )
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('虚拟批次导出仅含本次明细，且带经理/团队列', async () => {
    dataMocks.listCommissionPaidBatchItems.mockResolvedValue([
      {
        settlementId: 'cs1',
        orderId: 'o1',
        settleStage: 'prepay',
        amountCents: 540,
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '138****0000',
        productNameSnapshot: '产品A',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        operatorName: '管理员A',
        operatorRole: 'admin',
        remark: '',
        paidAt: '2026-11-22 10:00:00',
      },
    ])

    const csv = await service.exportCommissionPaidBatchCsv(
      {
        payDate: '2026-11-22',
        settleStage: 'prepay',
        managerId: 'm1',
        teamName: '金卢比22',
      },
      admin
    )

    expect(csv).toContain(
      '打款日期","类型","经理","团队","订单号","收款人","手机号","产品","金额(元)","操作人","备注'
    )
    expect(csv).toContain(
      '"预付","一队","金卢比22","o1","张三","138****0000","产品A","5.40","管理员A"'
    )
  })
})
