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
  listSettlementBatches: vi.fn(),
  listSettlementItems: vi.fn(),
  listCommissionPaidBatches: vi.fn(),
  listCommissionPaidBatchItems: vi.fn(),
  commissionPaidBatchId: vi.fn(() => 'cpb_test'),
  createSettlementBatchTx: vi.fn(),
  registerSettlementFunding: vi.fn(),
  reviewSettlementFunding: vi.fn(),
  cancelSettlementBatch: vi.fn(),
  applySettlementItemPayment: vi.fn(),
  confirmSettlementItem: vi.fn(),
  insertSettlementVoucher: vi.fn(),
  getSettlementReconciliation: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
// 通知派发是打款成功后的旁路动作：单测不落库，只验证资金结果
vi.mock('../NotificationService.js', () => ({
  queueSettlementPaidNotifications: vi.fn(),
  queueTeamTailPaidNotifications: vi.fn(),
}))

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
  settleMode: 'legacy_team_payout',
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
  receivedAt: null,
  receivedBy: '',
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

  it('订单带渠道价时：应付取渠道价、差价单独入 fee、订单金额仍是放单价', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, channelPriceCents: 10150 },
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

    const txInput = dataMocks.createSettlementBatchTx.mock.calls[0][0] as {
      totalPayableCents: number
      items: Array<{ payableAmountCents: number; grossAmountCents: number; feeCents: number }>
    }
    // 放单价 99.50 不变，渠道价 101.50，差价 2.00 归平台
    expect(txInput.items[0].grossAmountCents).toBe(9950)
    expect(txInput.items[0].feeCents).toBe(200)
    expect(txInput.items[0].payableAmountCents).toBe(10150)
    expect(txInput.totalPayableCents).toBe(10150)
  })

  it('渠道价低于放单价（脏数据）时回退到放单价，不产生负差价', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, channelPriceCents: 9000 },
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

    const txInput = dataMocks.createSettlementBatchTx.mock.calls[0][0] as {
      items: Array<{ payableAmountCents: number; feeCents: number }>
    }
    expect(txInput.items[0].feeCents).toBe(0)
    expect(txInput.items[0].payableAmountCents).toBe(9950)
  })

  it('待发放且未入批的订单可以生成批次', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, status: 'pending_payment' },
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

  it('已结算订单可以入批（经理结算独立于团队结算）', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, status: 'settled' },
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

  it('驳回单按 0 元入批，批次仍显式记录经理结算模式', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, status: 'rejected' },
    ])
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '张经理', teamName: '一队' })
    dataMocks.readSettlementBatchByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(batchRow)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: true,
      batchNo: 'ST20261115000002',
    })

    await service.createBatch({ orderIds: ['o1'], remark: '', idempotencyKey: 'k1' }, manager)

    const txInput = dataMocks.createSettlementBatchTx.mock.calls[0][0] as {
      settleMode: string
      totalPayableCents: number
      items: Array<{ payableAmountCents: number; grossAmountCents: number }>
    }
    expect(txInput.settleMode).toBe('manager_only')
    expect(txInput.totalPayableCents).toBe(0)
    expect(txInput.items[0].payableAmountCents).toBe(0)
    expect(txInput.items[0].grossAmountCents).toBe(0)
  })

  it('全部为 0 元时总额为 0，交由事务直接落终态', async () => {
    dataMocks.readOrdersForSettlement.mockResolvedValue([
      { ...approvedOrder, id: 'o1', status: 'rejected' },
      { ...approvedOrder, id: 'o2', status: 'rejected' },
    ])
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '张经理', teamName: '一队' })
    dataMocks.readSettlementBatchByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(batchRow)
    dataMocks.createSettlementBatchTx.mockResolvedValue({
      ok: true,
      batchNo: 'ST20261115000003',
    })

    await service.createBatch(
      { orderIds: ['o1', 'o2'], remark: '', idempotencyKey: 'k1' },
      manager
    )

    const txInput = dataMocks.createSettlementBatchTx.mock.calls[0][0] as {
      totalPayableCents: number
    }
    expect(txInput.totalPayableCents).toBe(0)
  })

  it('经理结算批次拒绝登记向推广者打款', async () => {
    dataMocks.readSettlementItem.mockResolvedValue({
      id: 'i1',
      batchId: 'b1',
      orderId: 'o1',
      status: 'included',
      active: 1,
      payableAmountCents: 9950,
      paidAmountCents: 0,
    })
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      status: 'funded',
    })

    await expect(
      service.payItem('i1', { amountCents: 9950 }, admin)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'MANAGER_ONLY_READONLY' },
    })
    expect(dataMocks.applySettlementItemPayment).not.toHaveBeenCalled()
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

  it('经理批次复核通过后重复通过幂等返回，不重复执行复核', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      status: 'completed',
    })

    const result = await service.reviewFunding('b1', 'approve', '', admin)

    expect(dataMocks.reviewSettlementFunding).not.toHaveBeenCalled()
    expect((result.batch as { status: string }).status).toBe('completed')
  })

  it('并发复核已完成时二次回读按幂等成功处理', async () => {
    dataMocks.readSettlementBatch
      .mockResolvedValueOnce({
        ...batchRow,
        settleMode: 'manager_only',
        status: 'funded_pending_review',
      })
      .mockResolvedValue({
        ...batchRow,
        settleMode: 'manager_only',
        status: 'completed',
      })
    dataMocks.reviewSettlementFunding.mockResolvedValue('STATUS_CONFLICT')

    const result = await service.reviewFunding('b1', 'approve', '', admin)

    expect(dataMocks.reviewSettlementFunding).toHaveBeenCalledTimes(1)
    expect((result.batch as { status: string }).status).toBe('completed')
  })

  it('登记付款金额与应付总额不一致时报 409', async () => {
    await expect(
      service.registerFunding(
        'b1',
        { amount: '50.00', fundingAccount: '招商银行 ****1234' },
        admin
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

  it('历史团队结算批次在经理端只读', async () => {
    await expect(
      service.registerFunding(
        'b1',
        { amount: '99.50', fundingAccount: '招商银行 ****1234' },
        manager
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'LEGACY_BATCH_READONLY' },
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

  it('废除接收确认后，历史 receivedAt 不再阻塞撤销', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      receivedAt: '2026-11-23 10:00:00',
    })
    dataMocks.readSettlementItemsByBatch.mockResolvedValue([
      { status: 'included', paidAmountCents: 0 },
    ])
    dataMocks.cancelSettlementBatch.mockResolvedValue('ok')

    await service.cancelBatch('b1', '', manager)

    expect(dataMocks.cancelSettlementBatch).toHaveBeenCalledWith('b1', {
      operatorId: 'm1',
      reason: '经理撤销批次',
    })
  })

  it('本经理创建且未登记付款的待付款批次可以撤销', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    dataMocks.readSettlementItemsByBatch.mockResolvedValue([
      { status: 'included', paidAmountCents: 0 },
    ])
    dataMocks.cancelSettlementBatch.mockResolvedValue('ok')

    await service.cancelBatch('b1', '重复创建', manager)

    expect(dataMocks.cancelSettlementBatch).toHaveBeenCalledWith('b1', {
      operatorId: 'm1',
      reason: '重复创建',
    })
  })

  it('已登记付款、复核通过（completed）均拒绝撤销', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      status: 'pending_funding',
      fundingRegisteredAt: '2026-11-23 09:00:00',
      fundingAmountCents: 9950,
    })
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_FUNDING_REGISTERED' },
    })

    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      status: 'completed',
    })
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_NOT_CANCELABLE' },
    })
  })

  it('已有打款/到账明细时拒绝撤销', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })

    dataMocks.readSettlementItemsByBatch.mockResolvedValue([
      { status: 'pending', paidAmountCents: 100 },
    ])
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_HAS_PAID_ITEMS' },
    })

    dataMocks.readSettlementItemsByBatch.mockResolvedValue([
      { status: 'confirmed', paidAmountCents: 9950 },
    ])
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_HAS_CONFIRMED_ITEMS' },
    })
  })

  it('团队结算引用由数据层阻断并透传原因', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    dataMocks.readSettlementItemsByBatch.mockResolvedValue([
      { status: 'included', paidAmountCents: 0 },
    ])
    dataMocks.cancelSettlementBatch.mockResolvedValue('HAS_TEAM_SETTLEMENT')

    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_HAS_TEAM_SETTLEMENT' },
    })
  })

  it('撤销仅限创建批次的经理本人，历史批次与管理员均被拒绝', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'manager_only',
      createdBy: 'm2',
    })
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({ statusCode: 403 })

    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    await expect(service.cancelBatch('b1', '', admin)).rejects.toMatchObject({ statusCode: 403 })

    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow })
    await expect(service.cancelBatch('b1', '', manager)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'LEGACY_BATCH_READONLY' },
    })
  })

  it('虚拟批次导出仅含本次明细，且带经理/团队列', async () => {
    dataMocks.listCommissionPaidBatchItems.mockResolvedValue([
      {
        settlementId: 'cs1',
        orderId: 'o1',
        settleStage: 'prepay',
        amountCents: 540,
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '13400000000',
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
      '打款日期","类型","经理","团队","订单号","用户姓名","手机号","产品","金额(元)","操作人","备注'
    )
    expect(csv).toContain(
      '"预付","一队","金卢比22","o1","张三","134****0000","产品A","5.40","管理员A"'
    )
  })
})
