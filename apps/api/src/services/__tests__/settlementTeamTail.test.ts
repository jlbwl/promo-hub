import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  readSettlementBatch: vi.fn(),
  listTeamTailSettlementsByBatch: vi.fn(),
  listTeamTailSettlementItemsBySettlementIds: vi.fn(),
  readOrdersForTeamTailExport: vi.fn(),
  isCompoundOrderRow: vi.fn(
    (row: { isCompoundCode?: number | boolean | null } | null | undefined) =>
      row?.isCompoundCode === true || Number(row?.isCompoundCode) === 1
  ),
  readCommissionSnapshotsForTeamTailExport: vi.fn(),
  readManager: vi.fn(),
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
  listSettlementItemsForExport: vi.fn(),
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
  updateTeamTailSettlementVoucherId: vi.fn(),
  getSettlementReconciliation: vi.fn(),
  generateTeamTailSettlementDrafts: vi.fn(),
  confirmTeamTailSettlement: vi.fn(),
  payTeamTailSettlement: vi.fn(),
  reopenTeamTailSettlement: vi.fn(),
  adjustTeamTailSettlement: vi.fn(),
  readTeamTailPreviewWithCarryIn: vi.fn(),
  readTeamTailBackfillPreview: vi.fn(),
  readTeamTailCarryoverHealth: vi.fn(),
  formatCarryInSummary: vi.fn(() => ''),
  readTeamTailSettlement: vi.fn(),
  readTeamTailSettlementDetail: vi.fn(),
  recalculateTeamTailSettlementDraft: vi.fn(),
  listTeamTailSettlementVouchersByIds: vi.fn(),
  listTeamUserIdsBySettlementIds: vi.fn(),
  readCustomersByTeamUserIds: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
// 打款成功后的通知是旁路动作：单测只验证资金结果与调用次数
vi.mock('../NotificationService.js', () => ({
  queueSettlementPaidNotifications: vi.fn(),
  queueTeamTailPaidNotifications: vi.fn(),
}))

import { queueTeamTailPaidNotifications } from '../NotificationService.js'
import { SettlementService } from '../SettlementService.js'

const admin = { id: 'a1', role: 'admin' as const, name: '平台管理员' }

const completedBatch = {
  id: 'b1',
  batchNo: 'ST20261115000001',
  settleMode: 'manager_only',
  status: 'completed',
  managerId: 'm1',
  createdBy: 'm1',
  totalPayableCents: 100000,
  fundingConfirmedAt: '2026-11-15 10:00:00',
  completedAt: '2026-11-15 10:00:00',
  createdAt: '2026-11-15 09:00:00',
}

const draftSettlement = {
  id: 's1',
  settlementNo: 'TTS20261115000001',
  sourceBatchId: 'b1',
  teamKey: 'm1::甲队',
  teamNameSnapshot: '甲队',
  status: 'draft',
  netAmountCents: 500,
  adjustmentCents: 0,
  qualifiedTailCents: 300,
  rejectedDeductionCents: 50,
  orderCount: 1,
  carryInCents: 0,
  carryoutCents: 0,
  paidAmountCents: 0,
  settlementDirection: 'payable',
}

const previewTeam = {
  teamKey: 'm1::甲队',
  teamName: '甲队',
  netAmountCents: 500,
  qualifiedTailCents: 300,
  rejectedDeductionCents: 50,
  orderCount: 1,
}

const previewOrder = {
  teamKey: 'm1::甲队',
  orderId: 'o1',
  kind: 'qualified',
  snapshotTailCents: 300,
  paidTailDeductionCents: 0,
  qualifiedTailCents: 300,
  deductionCents: 0,
}

const snapshotItem = {
  orderId: 'o1',
  kind: 'qualified',
  snapshotTailCents: 300,
  paidTailDeductionCents: 0,
  qualifiedTailCents: 300,
  deductionCents: 0,
}

const preview = {
  batch: { batchNo: completedBatch.batchNo },
  teams: [previewTeam],
  orders: [previewOrder],
  totals: {
    orderCount: 1,
    qualifiedCount: 1,
    qualifiedTailCents: 300,
    prepayRolledIntoTailCents: 0,
    paidTailDeductionCents: 0,
    rejectedCount: 0,
    rejectedPaidPrepayCents: 0,
    refundedCents: 0,
    offsetRecoveredCents: 0,
    rejectedDeductionCents: 50,
    pendingCount: 0,
    exceptionCount: 0,
    carryInCents: 0,
    netAmountCents: 500,
  },
}

function mockPreviewReads(): void {
  dataMocks.readSettlementBatch.mockResolvedValue(completedBatch)
  dataMocks.readTeamTailPreviewWithCarryIn.mockResolvedValue(preview)
}

describe('SettlementService 团队尾款侧（拆分后回归）', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
    mockPreviewReads()
  })

  it('预览 / 补生成预览 / 挂账体检：只读透传，不改库', async () => {
    dataMocks.readTeamTailBackfillPreview.mockResolvedValue({ teams: [], batch: {} })
    dataMocks.readTeamTailCarryoverHealth.mockResolvedValue({ warnings: [] })

    await expect(service.getTeamTailPreview('b1', admin)).resolves.toBe(preview)
    await expect(service.getTeamTailBackfillPreview('b1', admin)).resolves.toMatchObject({
      teams: [],
    })
    await expect(service.getTeamTailCarryoverHealth('b1', admin)).resolves.toMatchObject({
      warnings: [],
    })
    expect(dataMocks.readSettlementBatch).toHaveBeenCalledTimes(3)
  })

  it('批次未复核通过时拒绝查看尾款预览', async () => {
    dataMocks.readSettlementBatch.mockResolvedValue({ ...completedBatch, status: 'funded' })

    await expect(service.getTeamTailPreview('b1', admin)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'BATCH_NOT_COMPLETED' },
    })
  })

  it('生成尾款快照：按预览固化 draft，重复生成由数据层跳过', async () => {
    dataMocks.generateTeamTailSettlementDrafts.mockResolvedValue({
      createdCount: 1,
      existingCount: 0,
      settlements: [draftSettlement],
      skippedTeams: [],
    })

    const result = await service.generateTeamTailSettlements('b1', admin)

    expect(result.createdCount).toBe(1)
    expect(dataMocks.generateTeamTailSettlementDrafts).toHaveBeenCalledWith(
      expect.objectContaining({
        batch: completedBatch,
        preview,
        operator: { id: 'a1', name: '平台管理员' },
      })
    )
  })

  it('列表补充团队收款摘要；读取失败不阻断列表', async () => {
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue([draftSettlement])
    dataMocks.listTeamTailSettlementVouchersByIds.mockResolvedValue(new Map([['s1', [{ id: 'v1' }]]]))
    dataMocks.listTeamUserIdsBySettlementIds.mockResolvedValue(new Map([['s1', ['u1']]]))
    dataMocks.readCustomersByTeamUserIds.mockResolvedValue([
      { teamUserId: 'u1', teamPayment: { method: 'wechat' } },
    ])

    const list = await service.listTeamTailSettlements('b1', admin)
    expect(list[0].vouchers).toEqual([{ id: 'v1' }])

    dataMocks.readCustomersByTeamUserIds.mockRejectedValue(new Error('db down'))
    await expect(service.listTeamTailSettlements('b1', admin)).resolves.toHaveLength(1)
  })

  it('详情不存在时返回 404', async () => {
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue(null)

    await expect(service.getTeamTailSettlementDetail('s1', admin)).rejects.toMatchObject({
      statusCode: 404,
    })
  })

  it('重算 draft：团队已无成员时拒绝', async () => {
    dataMocks.readTeamTailSettlement.mockResolvedValue(draftSettlement)
    dataMocks.readTeamTailPreviewWithCarryIn.mockResolvedValue({ ...preview, teams: [] })

    await expect(
      service.recalculateTeamTailSettlement('s1', '重算', admin)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'TEAM_NOT_FOUND_IN_PREVIEW' },
    })
  })

  it('重算 draft：成功返回新快照', async () => {
    dataMocks.readTeamTailSettlement.mockResolvedValue(draftSettlement)
    dataMocks.recalculateTeamTailSettlementDraft.mockResolvedValue({
      ok: true,
      settlement: { ...draftSettlement, recalcCount: 2 },
    })

    const result = await service.recalculateTeamTailSettlement('s1', '重算', admin)
    expect(result.recalcCount).toBe(2)
  })

  it('确认 draft：快照与当前预览一致时确认成功并透传结案标记', async () => {
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue({
      settlement: draftSettlement,
      items: [snapshotItem],
    })
    dataMocks.confirmTeamTailSettlement.mockResolvedValue({
      ok: true,
      settlement: { ...draftSettlement, status: 'confirmed' },
      idempotent: false,
      closedDeductionCount: 0,
      closedAsNoPayment: true,
    })

    const result = await service.confirmTeamTailSettlement('s1', {}, admin)
    expect(result.closedAsNoPayment).toBe(true)
  })

  it('确认 draft：快照与当前数据不一致时要求先重算', async () => {
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue({
      settlement: draftSettlement,
      items: [{ ...snapshotItem, snapshotTailCents: 999 }],
    })

    await expect(service.confirmTeamTailSettlement('s1', {}, admin)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'TEAM_SNAPSHOT_STALE' },
    })
    expect(dataMocks.confirmTeamTailSettlement).not.toHaveBeenCalled()
  })

  it('确认失败原因逐条映射为原错误码', async () => {
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue({
      settlement: { ...draftSettlement, status: 'confirmed' },
      items: [],
    })

    dataMocks.confirmTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'ORDER_CONFLICT',
      conflicts: [{ orderId: 'o9' }],
    })
    await expect(service.confirmTeamTailSettlement('s1', {}, admin)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'TEAM_SETTLEMENT_ORDER_CONFLICT', conflicts: [{ orderId: 'o9' }] },
    })

    dataMocks.confirmTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'ALREADY_PAID',
    })
    await expect(service.confirmTeamTailSettlement('s1', {}, admin)).rejects.toMatchObject({
      details: { reason: 'TEAM_SETTLEMENT_PAID' },
    })
  })

  it('确认时尾款双重前置未满足：返回前置原因与缺失条件', async () => {
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue({
      settlement: { ...draftSettlement, status: 'confirmed' },
      items: [],
    })
    dataMocks.confirmTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'BATCH_FUNDING_NOT_CONFIRMED',
      batchId: 'b1',
      batchNo: 'ST1',
      missingConditions: ['FUNDING'],
    })

    await expect(service.confirmTeamTailSettlement('s1', {}, admin)).rejects.toMatchObject({
      statusCode: 409,
      details: {
        reason: 'BATCH_FUNDING_NOT_CONFIRMED',
        batchId: 'b1',
        missingConditions: ['FUNDING'],
      },
    })
  })

  it('打款成功：已打款幂等不重复通知，正常打款派发一次通知', async () => {
    dataMocks.payTeamTailSettlement
      .mockResolvedValueOnce({
        ok: true,
        settlement: draftSettlement,
        alreadyPaid: false,
        paidOrderCount: 1,
        paidTailCents: 500,
        unsettledOrderCount: 0,
      })
      .mockResolvedValueOnce({
        ok: true,
        settlement: draftSettlement,
        alreadyPaid: true,
        paidOrderCount: 1,
        paidTailCents: 500,
        unsettledOrderCount: 0,
      })

    await service.payTeamTailSettlement('s1', { amountCents: 500 }, admin)
    expect(queueTeamTailPaidNotifications).toHaveBeenCalledTimes(1)

    await service.payTeamTailSettlement('s1', { amountCents: 500 }, admin)
    expect(queueTeamTailPaidNotifications).toHaveBeenCalledTimes(1)
  })

  it('打款金额必须是整数分', async () => {
    await expect(
      service.payTeamTailSettlement('s1', { amountCents: 1.5 }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(dataMocks.payTeamTailSettlement).not.toHaveBeenCalled()
  })

  it('打款失败原因逐条映射为原错误码', async () => {
    dataMocks.payTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'AMOUNT_MISMATCH',
      expectedNetAmountCents: 500,
    })
    await expect(
      service.payTeamTailSettlement('s1', { amountCents: 400 }, admin)
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'TEAM_SETTLEMENT_AMOUNT_MISMATCH', expectedNetAmountCents: 500 },
    })

    dataMocks.payTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'VOUCHER_REQUIRED',
    })
    await expect(
      service.payTeamTailSettlement('s1', { amountCents: 500 }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })

    dataMocks.payTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'BATCH_NOT_REVIEWED',
      missingConditions: ['REVIEW'],
    })
    await expect(
      service.payTeamTailSettlement('s1', { amountCents: 500 }, admin)
    ).rejects.toMatchObject({
      details: { reason: 'BATCH_NOT_REVIEWED', missingConditions: ['REVIEW'] },
    })
  })

  it('退回 draft：必须填写原因，已抵扣往期时拒绝', async () => {
    await expect(
      service.reopenTeamTailSettlement('s1', { reason: '  ' }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })

    dataMocks.reopenTeamTailSettlement.mockResolvedValue({
      ok: false,
      reason: 'ALREADY_CARRIED_IN',
    })
    await expect(
      service.reopenTeamTailSettlement('s1', { reason: '算错了' }, admin)
    ).rejects.toMatchObject({
      details: { reason: 'TEAM_SETTLEMENT_ALREADY_CARRIED_IN' },
    })

    dataMocks.reopenTeamTailSettlement.mockResolvedValue({
      ok: true,
      settlement: { ...draftSettlement },
    })
    await expect(
      service.reopenTeamTailSettlement('s1', { reason: '算错了' }, admin)
    ).resolves.toMatchObject({ settlement: { id: 's1' } })
  })

  it('调整单：净额必须整数分，无变化时不写库', async () => {
    await expect(
      service.adjustTeamTailSettlement('s1', { netAmountCents: 1.5, reason: '调' }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })

    dataMocks.adjustTeamTailSettlement.mockResolvedValue({ ok: false, reason: 'NO_CHANGE' })
    await expect(
      service.adjustTeamTailSettlement('s1', { netAmountCents: 100, reason: '调' }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })
  })

  it('批量确认：跳过已处理单，单笔失败不影响其他单', async () => {
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue([
      { ...draftSettlement, id: 's1', status: 'draft' },
      { ...draftSettlement, id: 's2', status: 'paid' },
      { ...draftSettlement, id: 's3', status: 'confirmed' },
      { ...draftSettlement, id: 's4', status: 'no_payment' },
      { ...draftSettlement, id: 's5', status: 'draft' },
    ])
    dataMocks.readTeamTailSettlementDetail.mockResolvedValue({
      settlement: draftSettlement,
      items: [snapshotItem],
    })
    dataMocks.confirmTeamTailSettlement
      .mockResolvedValueOnce({
        ok: true,
        settlement: { ...draftSettlement, status: 'confirmed' },
        idempotent: false,
        closedDeductionCount: 0,
        closedAsNoPayment: false,
      })
      .mockRejectedValueOnce(new Error('事务失败'))

    const result = (await service.batchConfirmTeamTailSettlements(
      'b1',
      { ids: ['s1', 's2', 's3', 's4', 's5', 's404'] },
      admin
    )) as { results: Array<Record<string, unknown>>; summary: Record<string, number> }

    expect(result.summary).toMatchObject({ total: 6, confirmed: 1, skipped: 3, failed: 2 })
    expect(result.results.find((row) => row.id === 's404')).toMatchObject({
      reason: 'NOT_IN_BATCH',
    })
  })

  it('批量打款：缺凭证的单直接失败，逐单复用单张打款', async () => {
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue([
      { ...draftSettlement, id: 's1', status: 'confirmed' },
      { ...draftSettlement, id: 's2', status: 'paid' },
    ])
    dataMocks.payTeamTailSettlement.mockResolvedValueOnce({
      ok: true,
      settlement: draftSettlement,
      alreadyPaid: false,
      paidOrderCount: 1,
      paidTailCents: 500,
      unsettledOrderCount: 0,
    })

    const result = (await service.batchPayTeamTailSettlements(
      'b1',
      {
        items: [
          { id: 's1', amountCents: 500, voucherId: 'v1', voucherNo: 'P1' },
          { id: 's2', amountCents: 500, voucherId: 'v2', voucherNo: 'P2' },
          { id: 's1', amountCents: 500 },
        ],
      },
      admin
    )) as { results: Array<Record<string, unknown>>; summary: Record<string, number> }

    expect(result.summary).toMatchObject({ total: 3, paid: 1, alreadyPaid: 1, failed: 1 })
  })

  it('上传尾款凭证：已打款拒绝，同哈希幂等复用', async () => {
    dataMocks.readTeamTailSettlement.mockResolvedValue({ ...draftSettlement, status: 'paid' })
    await expect(
      service.uploadTeamTailSettlementVoucher(
        's1',
        { storageKey: 'k', fileName: 'a.png', mime: 'image/png', size: 1, fileHash: 'h' },
        admin
      )
    ).rejects.toMatchObject({ details: { reason: 'TEAM_SETTLEMENT_PAID' } })

    dataMocks.readTeamTailSettlement.mockResolvedValue(draftSettlement)
    dataMocks.readSettlementVoucherByHash.mockResolvedValue({ id: 'v1', size: 1 })
    const reused = await service.uploadTeamTailSettlementVoucher(
      's1',
      { storageKey: 'k', fileName: 'a.png', mime: 'image/png', size: 1, fileHash: 'h' },
      admin
    )
    expect(reused.reused).toBe(true)
    expect(dataMocks.updateTeamTailSettlementVoucherId).toHaveBeenCalledWith('s1', 'v1')
  })
})
