import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 结算读侧与明细资金动作（settlement/SettlementPayout）。
 *
 * 这里直接测拆分后的实现类，而不是走 SettlementService 门面：
 * 门面只做转发，资金分支全在本文件对应的方法里，走门面会把「哪个文件没覆盖」测不出来。
 */

const dataMocks = vi.hoisted(() => ({
  applySettlementItemPayment: vi.fn(),
  commissionPaidBatchId: vi.fn(() => 'cpb_1'),
  confirmSettlementItem: vi.fn(),
  getSettlementReconciliation: vi.fn(),
  insertSettlementVoucher: vi.fn(),
  listCommissionPaidBatchItems: vi.fn(),
  listCommissionPaidBatches: vi.fn(),
  listSettlementBatches: vi.fn(),
  listSettlementItems: vi.fn(),
  listSettlementItemsForExport: vi.fn(),
  readSettlementBatch: vi.fn(),
  readSettlementItem: vi.fn(),
  readSettlementItemsByBatch: vi.fn(),
  readSettlementVoucher: vi.fn(),
  readSettlementVoucherByHash: vi.fn(),
  readSettlementVouchersByBatch: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import { SettlementPayout } from '../settlement/SettlementPayout.js'

const manager = { id: 'm1', role: 'manager' as const }
const admin = { id: 'a1', role: 'admin' as const }

const batchRow = {
  id: 'b1',
  batchNo: 'ST20261115000001',
  managerId: 'm1',
  managerNameSnapshot: '一队',
  settleMode: 'legacy_team_payout',
  status: 'funded',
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

const itemRow = {
  id: 'i1',
  batchId: 'b1',
  orderId: 'o1',
  active: 1,
  status: 'pending',
  payeeNameSnapshot: '张三',
  payeePhoneSnapshot: '13800000000',
  payeeAccountSnapshot: 'alipay-acc-1',
  productNameSnapshot: '产品A / 套餐1',
  grossAmountCents: 9950,
  feeCents: 0,
  payableAmountCents: 9950,
  paidAmountCents: 0,
  adjustedAmountCents: 0,
  isBackfill: 0,
  createdAt: '2026-11-15 10:00:00',
}

const voucherRow = {
  id: 'v1',
  scope: 'batch_funding',
  batchId: 'b1',
  itemId: '',
  fileUrl: '/api/settlement/vouchers/v1',
  storageKey: 'store/v1.png',
  fileHash: 'hash-1',
  fileName: '付款截图.png',
  mime: 'image/png',
  size: '1024',
  uploadedBy: 'm1',
  createdAt: '2026-11-15 10:00:00',
}

/** 断言抛出的 AppError 关键字段（reason 在 details 里，用于区分同一状态码的不同资金拦截） */
async function expectAppError(
  promise: Promise<unknown>,
  expected: { status: number; reason?: string; message?: string }
): Promise<void> {
  await expect(promise).rejects.toThrow()
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason as { statusCode?: number; message?: string; details?: { reason?: string } }
  )
  expect(error?.statusCode).toBe(expected.status)
  if (expected.reason) expect(error?.details?.reason).toBe(expected.reason)
  if (expected.message) expect(error?.message).toContain(expected.message)
}

const payout = new SettlementPayout()

const uploadInput = {
  storageKey: 'store/new.png',
  fileName: '凭证.png',
  mime: 'image/png',
  size: 2048,
  fileHash: 'hash-new',
}

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.readSettlementBatch.mockResolvedValue(batchRow)
  dataMocks.readSettlementItem.mockResolvedValue(itemRow)
  dataMocks.readSettlementItemsByBatch.mockResolvedValue([itemRow])
  dataMocks.readSettlementVouchersByBatch.mockResolvedValue([voucherRow])
  dataMocks.listSettlementBatches.mockResolvedValue({ list: [], total: 0 })
  dataMocks.listSettlementItems.mockResolvedValue({ list: [], total: 0 })
})

describe('批次列表与详情（读侧）', () => {
  it('经理只能按自己的 id 查，管理员可按 managerId 筛选', async () => {
    await payout.listBatches({ page: 1, pageSize: 20 }, manager)
    expect(dataMocks.listSettlementBatches).toHaveBeenLastCalledWith(
      expect.objectContaining({ managerId: 'm1' })
    )

    await payout.listBatches({ managerId: 'm2', page: 2, pageSize: 50 }, admin)
    expect(dataMocks.listSettlementBatches).toHaveBeenLastCalledWith(
      expect.objectContaining({ managerId: 'm2' })
    )
  })

  it('分页参数归一：页码下限 1、每页上限 100', async () => {
    await payout.listBatches({ page: 0, pageSize: 0 }, admin)
    const returned = await payout.listBatches({ page: 0, pageSize: 0 }, admin)
    expect(returned.page).toBe(1)
    expect(returned.pageSize).toBe(20)

    const capped = await payout.listBatches({ page: 3, pageSize: 500 }, admin)
    expect(capped.pageSize).toBe(100)
  })

  it('批次不存在时报 404', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue(null)
    await expectAppError(payout.getBatchDetail('b1', admin), { status: 404 })
  })

  it('经理访问他人批次按越权拒绝', async () => {
    await expectAppError(payout.getBatchDetail('b1', { id: 'm2', role: 'manager' }), { status: 403 })
  })

  it('详情只返回批次级付款凭证，明细按快照脱敏手机号', async () => {
    const detail = await payout.getBatchDetail('b1', admin)
    expect(detail.vouchers).toHaveLength(1)
    expect((detail.items as Array<Record<string, unknown>>)[0].payeePhoneSnapshot).toBe('138****0000')
    expect(detail.batch).not.toHaveProperty('canCancel')
  })

  it('经理端 canCancel 只在「本人创建、未登记付款、无已付明细」时为 true', async () => {
    const cancelable = {
      ...batchRow,
      settleMode: 'manager_only',
      status: 'pending_funding',
    }
    dataMocks.readSettlementBatch.mockResolvedValue(cancelable)
    const allowed = await payout.getBatchDetail('b1', manager)
    expect((allowed.batch as Record<string, unknown>).canCancel).toBe(true)

    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>[]]> = [
      ['非 manager_only 批次', { settleMode: 'legacy_team_payout' }, [itemRow]],
      ['已登记付款', { fundingAmountCents: 9950 }, [itemRow]],
      ['已有付款时间', { fundingRegisteredAt: '2026-11-15 10:00:00' }, [itemRow]],
      ['非本人创建', { createdBy: 'm9' }, [itemRow]],
      [
        '已有打款明细',
        {},
        [{ ...itemRow, status: 'paid', paidAmountCents: 100 }],
      ],
    ]
    for (const [, overrides, items] of cases) {
      dataMocks.readSettlementBatch.mockResolvedValue({ ...cancelable, ...overrides })
      dataMocks.readSettlementItemsByBatch.mockResolvedValue(items)
      const detail = await payout.getBatchDetail('b1', manager)
      expect((detail.batch as Record<string, unknown>).canCancel).toBe(false)
    }
  })

  it('明细列表补批次号与经理 id，分页同样归一', async () => {
    dataMocks.listSettlementItems.mockResolvedValue({
      list: [{ ...itemRow, batchNo: 'ST1', managerId: 'm1' }],
      total: 1,
    })
    const result = await payout.listItems({ page: 0, pageSize: 0 }, manager)
    expect(dataMocks.listSettlementItems).toHaveBeenCalledWith(
      expect.objectContaining({ managerId: 'm1' })
    )
    expect(result.page).toBe(1)
    expect(result.pageSize).toBe(20)
    expect((result.list[0] as Record<string, unknown>).batchNo).toBe('ST1')
  })
})

describe('明细打款登记的前置校验链', () => {
  const payInput = { amountCents: 5000, paymentMethod: 'alipay', payoutVoucherNo: 'P-1' }

  it('明细不存在、已删除时报 404', async () => {
    dataMocks.readSettlementItem.mockResolvedValue(null)
    await expectAppError(payout.payItem('i1', payInput, admin), { status: 404 })

    dataMocks.readSettlementItem.mockResolvedValue({ ...itemRow, active: null })
    await expectAppError(payout.payItem('i1', payInput, admin), { status: 404 })
  })

  it('批次不存在时报 404', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue(null)
    await expectAppError(payout.payItem('i1', payInput, admin), { status: 404 })
  })

  it('经理结算批次不允许登记向推广者打款', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    await expectAppError(payout.payItem('i1', payInput, admin), {
      status: 409,
      reason: 'MANAGER_ONLY_READONLY',
    })
  })

  it('金额非法（负数 / 超两位小数）按 400 拦截', async () => {
    await expectAppError(payout.payItem('i1', { amountCents: -1 }, admin), { status: 400 })
    await expectAppError(payout.payItem('i1', { amount: '10.001' }, admin), { status: 400 })
  })

  it('已确认到账、状态不允许、批次未到款、超额分别给出不同 reason', async () => {
    dataMocks.readSettlementItem.mockResolvedValue({ ...itemRow, status: 'confirmed' })
    await expectAppError(payout.payItem('i1', payInput, admin), {
      status: 409,
      reason: 'ITEM_ALREADY_CONFIRMED',
    })

    dataMocks.readSettlementItem.mockResolvedValue({ ...itemRow, status: 'canceled' })
    await expectAppError(payout.payItem('i1', payInput, admin), {
      status: 409,
      reason: 'INVALID_ITEM_STATUS',
    })

    dataMocks.readSettlementItem.mockResolvedValue(itemRow)
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, status: 'pending_funding' })
    await expectAppError(payout.payItem('i1', payInput, admin), {
      status: 409,
      reason: 'BATCH_NOT_FUNDED',
    })

    dataMocks.readSettlementBatch.mockResolvedValue(batchRow)
    await expectAppError(payout.payItem('i1', { amountCents: 9951 }, admin), {
      status: 409,
      reason: 'OVERPAY',
    })
  })

  it('打款凭证必须属于本明细且 scope=item_payout', async () => {
    dataMocks.readSettlementVoucher.mockResolvedValue({ ...voucherRow, scope: 'batch_funding' })
    await expectAppError(payout.payItem('i1', { ...payInput, voucherId: 'v1' }, admin), {
      status: 400,
    })
  })

  it('数据层返回的失败原因逐个映射成对应错误码', async () => {
    const cases: Array<[string, number, string]> = [
      ['OVERPAY', 409, 'OVERPAY'],
      ['BATCH_NOT_FUNDED', 409, 'BATCH_NOT_FUNDED'],
      ['NOT_FOUND', 404, ''],
    ]
    for (const [reason, status, expectedReason] of cases) {
      dataMocks.applySettlementItemPayment.mockResolvedValue({ ok: false, reason })
      const promise = payout.payItem('i1', payInput, admin)
      await expectAppError(promise, expectedReason ? { status, reason: expectedReason } : { status })
    }

    dataMocks.applySettlementItemPayment.mockResolvedValue({ ok: false, reason: 'STATUS_CHANGED' })
    await expectAppError(payout.payItem('i1', payInput, admin), {
      status: 409,
      reason: 'INVALID_ITEM_STATUS',
    })
  })

  it('登记成功时回传最新明细与批次；批次已被清理时 batch 返回 null', async () => {
    dataMocks.applySettlementItemPayment.mockResolvedValue({
      ok: true,
      item: { ...itemRow, status: 'paid', paidAmountCents: 5000 },
    })
    const result = await payout.payItem('i1', payInput, admin)
    expect((result.item as Record<string, unknown>).status).toBe('paid')
    expect((result.batch as Record<string, unknown>).batchNo).toBe('ST20261115000001')

    dataMocks.readSettlementBatch.mockResolvedValueOnce(batchRow).mockResolvedValueOnce(null)
    const cleared = await payout.payItem('i1', payInput, admin)
    expect(cleared.batch).toBeNull()
  })
})

describe('到账确认', () => {
  it('仅管理员可确认，其余角色 403', async () => {
    await expectAppError(payout.confirmItem('i1', manager), { status: 403 })
  })

  it('明细不存在时报 404', async () => {
    dataMocks.readSettlementItem.mockResolvedValue(null)
    await expectAppError(payout.confirmItem('i1', admin), { status: 404 })
  })

  it('数据层失败原因映射：NOT_FOUND / ORDER_STATE_CONFLICT / 状态不合法', async () => {
    dataMocks.confirmSettlementItem.mockResolvedValue({ ok: false, reason: 'NOT_FOUND' })
    await expectAppError(payout.confirmItem('i1', admin), { status: 404 })

    dataMocks.confirmSettlementItem.mockResolvedValue({
      ok: false,
      reason: 'ORDER_STATE_CONFLICT',
    })
    await expectAppError(payout.confirmItem('i1', admin), {
      status: 409,
      reason: 'ORDER_STATE_CONFLICT',
    })

    dataMocks.confirmSettlementItem.mockResolvedValue({
      ok: false,
      reason: 'INVALID_STATUS',
      item: { status: 'pending' },
    })
    await expectAppError(payout.confirmItem('i1', admin), {
      status: 409,
      reason: 'INVALID_ITEM_STATUS',
    })
  })

  it('确认成功回传明细与批次状态', async () => {
    dataMocks.confirmSettlementItem.mockResolvedValue({
      ok: true,
      item: { ...itemRow, status: 'confirmed' },
      batchStatus: 'completed',
    })
    const result = await payout.confirmItem('i1', admin)
    expect(result.batchStatus).toBe('completed')
    expect((result.item as Record<string, unknown>).status).toBe('confirmed')

    dataMocks.readSettlementBatch.mockResolvedValue(null)
    const cleared = await payout.confirmItem('i1', admin)
    expect(cleared.batch).toBeNull()
  })
})

describe('凭证上传与下载', () => {
  it('批次不存在 404、跨经理 403', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue(null)
    await expectAppError(payout.uploadVoucher('b1', uploadInput, admin), { status: 404 })

    dataMocks.readSettlementBatch.mockResolvedValue(batchRow)
    await expectAppError(payout.uploadVoucher('b1', uploadInput, { id: 'm2', role: 'manager' }), {
      status: 403,
    })
  })

  it('历史批次对经理只读、已结束批次一律拒绝', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({
      ...batchRow,
      settleMode: 'legacy_team_payout',
    })
    await expectAppError(payout.uploadVoucher('b1', uploadInput, manager), {
      status: 409,
      reason: 'LEGACY_BATCH_READONLY',
    })

    for (const status of ['canceled', 'completed']) {
      dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, status })
      await expectAppError(payout.uploadVoucher('b1', uploadInput, admin), {
        status: 409,
        reason: 'INVALID_BATCH_STATUS',
      })
    }
  })

  it('经理结算批次不允许再传明细打款凭证', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    await expectAppError(
      payout.uploadVoucher('b1', { ...uploadInput, scope: 'item_payout', itemId: 'i1' }, admin),
      { status: 409, reason: 'MANAGER_ONLY_READONLY' }
    )
  })

  it('明细打款凭证必须带明细 id，且明细要属于当前批次', async () => {
    await expectAppError(payout.uploadVoucher('b1', { ...uploadInput, scope: 'item_payout' }, admin), {
      status: 400,
    })

    dataMocks.readSettlementItem.mockResolvedValue({ ...itemRow, batchId: 'b2' })
    await expectAppError(
      payout.uploadVoucher('b1', { ...uploadInput, scope: 'item_payout', itemId: 'i1' }, admin),
      { status: 400 }
    )
  })

  it('同一文件重复上传直接复用已有凭证', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    dataMocks.readSettlementVoucherByHash.mockResolvedValue(voucherRow)
    const result = await payout.uploadVoucher('b1', uploadInput, manager)
    expect(result.reused).toBe(true)
    expect(dataMocks.insertSettlementVoucher).not.toHaveBeenCalled()
  })

  it('写入冲突时先回查重放凭证，查不到才报冲突', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    dataMocks.readSettlementVoucherByHash
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(voucherRow)
    dataMocks.insertSettlementVoucher.mockResolvedValue({ ok: false })
    const replayed = await payout.uploadVoucher('b1', uploadInput, manager)
    expect(replayed.reused).toBe(true)

    dataMocks.readSettlementVoucherByHash.mockResolvedValue(null)
    await expectAppError(payout.uploadVoucher('b1', uploadInput, manager), {
      status: 409,
      reason: 'VOUCHER_CONFLICT',
    })
  })

  it('写入成功但回读不到凭证时报 404，正常时返回新凭证', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, settleMode: 'manager_only' })
    dataMocks.readSettlementVoucherByHash.mockResolvedValue(null)
    dataMocks.insertSettlementVoucher.mockResolvedValue({ ok: true })
    dataMocks.readSettlementVoucher.mockResolvedValue(null)
    await expectAppError(payout.uploadVoucher('b1', uploadInput, manager), { status: 404 })

    dataMocks.readSettlementVoucher.mockResolvedValue(voucherRow)
    const result = await payout.uploadVoucher('b1', uploadInput, manager)
    expect(result.reused).toBe(false)
    expect(dataMocks.insertSettlementVoucher).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: 'batch_funding', batchId: 'b1', itemId: '', uploadedBy: 'm1' })
    )
  })

  it('下载前校验凭证、批次与归属', async () => {
    dataMocks.readSettlementVoucher.mockResolvedValue(null)
    await expectAppError(payout.getVoucherForDownload('v1', admin), { status: 404 })

    dataMocks.readSettlementVoucher.mockResolvedValue(voucherRow)
    dataMocks.readSettlementBatch.mockResolvedValue(null)
    await expectAppError(payout.getVoucherForDownload('v1', admin), { status: 404 })

    dataMocks.readSettlementBatch.mockResolvedValue(batchRow)
    await expectAppError(payout.getVoucherForDownload('v1', { id: 'm2', role: 'manager' }), {
      status: 403,
    })

    const voucher = await payout.getVoucherForDownload('v1', manager)
    expect(voucher.storageKey).toBe('store/v1.png')
  })
})

describe('对账单与明细导出', () => {
  it('批次对账单：未登记付款金额留空，已登记按元输出', async () => {
    const csv = await payout.exportBatchCsv('b1', admin)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('ST20261115000001')
    expect(csv.split('\n')[1].split(',')[5]).toBe('""')

    dataMocks.readSettlementBatch.mockResolvedValue({ ...batchRow, fundingAmountCents: 9950 })
    const funded = await payout.exportBatchCsv('b1', admin)
    expect(funded.split('\n')[1].split(',')[5]).toBe('"99.50"')
  })

  it('明细导出无数据时也给出只有表头的 CSV', async () => {
    dataMocks.listSettlementItemsForExport.mockResolvedValue([])
    const chunks: string[] = []
    for await (const chunk of await payout.exportItemsCsv({}, manager)) chunks.push(chunk)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toContain('批次号')
    expect(chunks[0]).not.toContain('ST20261115000001')
  })

  it('明细导出按 (createdAt, id) 游标分批：满批继续读，不满批结束', async () => {
    const fullBatch = Array.from({ length: 500 }, (_, index) => ({
      ...itemRow,
      id: `i${index}`,
      batchNo: 'ST1',
      createdAt: '2026-11-15 10:00:00',
    }))
    dataMocks.listSettlementItemsForExport
      .mockResolvedValueOnce(fullBatch)
      .mockResolvedValueOnce([itemRow])

    const chunks: string[] = []
    for await (const chunk of await payout.exportItemsCsv({ status: 'pending' }, manager)) {
      chunks.push(chunk)
    }

    expect(chunks).toHaveLength(2)
    expect(chunks[1].startsWith('\uFEFF')).toBe(false)
    expect(dataMocks.listSettlementItemsForExport).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ managerId: 'm1' }),
      { createdAt: '2026-11-15 10:00:00', id: 'i499' },
      500
    )
  })
})

describe('平台应付聚合（预付/尾款虚拟批次）', () => {
  const paidBatchRow = {
    payDate: '2026-11-20',
    settleStage: 'tail',
    managerId: 'm1',
    managerNameSnapshot: '一队',
    teamName: '团队A',
    itemCount: '2',
    amountCents: '9900',
    paidAt: '2026-11-20 10:00:00',
    operatorNames: '管理员A,管理员B',
  }

  it('仅管理员可查虚拟批次与明细', async () => {
    await expectAppError(payout.listCommissionPaidBatches({}, manager), { status: 403 })
    await expectAppError(
      payout.listCommissionPaidBatchItems({ settleStage: 'tail' }, manager),
      { status: 403 }
    )
    await expectAppError(
      payout.exportCommissionPaidBatchCsv({ settleStage: 'tail' }, manager),
      { status: 403 }
    )
    await expectAppError(payout.getReconciliation({}, manager), { status: 403 })
  })

  it('虚拟批次号带类型、日期与团队，操作人去重字段按逗号拆分', async () => {
    dataMocks.listCommissionPaidBatches.mockResolvedValue({ list: [paidBatchRow], total: 1 })
    const result = await payout.listCommissionPaidBatches({ page: 0, pageSize: 999 }, admin)
    const row = (result.list as Array<Record<string, unknown>>)[0]
    expect(row.batchNo).toBe('尾款-20261120-团队A')
    expect(row.settleStageText).toBe('尾款')
    expect(row.operatorNames).toEqual(['管理员A', '管理员B'])
    expect(row.itemCount).toBe(2)
    expect(result.page).toBe(1)
    expect(result.pageSize).toBe(100)

    dataMocks.listCommissionPaidBatches.mockResolvedValue({
      list: [{ ...paidBatchRow, settleStage: 'prepay', teamName: '', operatorNames: '' }],
      total: 1,
    })
    const prepay = await payout.listCommissionPaidBatches({}, admin)
    const prepayRow = (prepay.list as Array<Record<string, unknown>>)[0]
    expect(prepayRow.settleStageText).toBe('预付')
    // 团队为空时批次号回退到经理名
    expect(prepayRow.batchNo).toBe('预付-20261120-一队')
    expect(prepayRow.operatorNames).toEqual([])
  })

  it('虚拟批次明细拒绝非法结算类型', async () => {
    await expectAppError(
      payout.listCommissionPaidBatchItems({ settleStage: 'unknown' }, admin),
      { status: 400 }
    )
    await expectAppError(
      payout.exportCommissionPaidBatchCsv({ settleStage: 'unknown' }, admin),
      { status: 400 }
    )
  })

  it('虚拟批次明细按类型出文案、手机号脱敏', async () => {
    dataMocks.listCommissionPaidBatchItems.mockResolvedValue([
      {
        settlementId: 's1',
        orderId: 'o1',
        settleStage: 'tail',
        amountCents: '5000',
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '13800000000',
        productNameSnapshot: '产品A',
        managerNameSnapshot: '一队',
        teamName: '团队A',
        operatorName: '管理员A',
        operatorRole: 'admin',
        remark: '',
        paidAt: '2026-11-20 10:00:00',
      },
      {
        settlementId: 's2',
        orderId: 'o2',
        settleStage: 'prepay',
        amountCents: '4900',
        payeeNameSnapshot: '李四',
        payeePhoneSnapshot: '13900000000',
        productNameSnapshot: '产品B',
        managerNameSnapshot: '一队',
        teamName: '团队A',
        operatorName: '管理员A',
        operatorRole: 'admin',
        remark: '',
        paidAt: '2026-11-20 10:00:00',
      },
    ])

    const result = await payout.listCommissionPaidBatchItems({ settleStage: 'tail' }, admin)
    const rows = result.list as Array<Record<string, unknown>>
    expect(rows[0].settleStageText).toBe('尾款')
    expect(rows[1].settleStageText).toBe('预付')
    expect(rows[0].payeePhoneSnapshot).toBe('138****0000')
    expect(rows[0].amountCents).toBe(5000)
  })

  it('虚拟批次导出带表头，金额按元、手机号脱敏', async () => {
    dataMocks.listCommissionPaidBatchItems.mockResolvedValue([
      {
        orderId: 'o1',
        settleStage: 'tail',
        amountCents: 5000,
        payeeNameSnapshot: '张三',
        payeePhoneSnapshot: '13800000000',
        productNameSnapshot: '产品A',
        managerNameSnapshot: '一队',
        teamName: '团队A',
        operatorName: '管理员A',
        remark: '备注',
        paidAt: '2026-11-20 10:00:00',
      },
    ])
    const csv = await payout.exportCommissionPaidBatchCsv({ settleStage: 'tail' }, admin)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('打款日期')
    expect(csv).toContain('50.00')
    expect(csv).toContain('138****0000')
  })

  it('对账汇总原样透传数据层结果', async () => {
    dataMocks.getSettlementReconciliation.mockResolvedValue({ totalPayableCents: 100 })
    const result = await payout.getReconciliation({ managerId: 'm1' }, admin)
    expect(result).toEqual({ totalPayableCents: 100 })
  })
})
