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
  listCommissionPaidBatches: vi.fn(),
  listCommissionPaidBatchItems: vi.fn(),
  createSettlementBatchTx: vi.fn(),
  registerSettlementFunding: vi.fn(),
  reviewSettlementFunding: vi.fn(),
  cancelSettlementBatch: vi.fn(),
  applySettlementItemPayment: vi.fn(),
  confirmSettlementItem: vi.fn(),
  insertSettlementVoucher: vi.fn(),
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
}))

vi.mock('../../data/index.js', () => dataMocks)

import {
  SettlementService,
  MAX_TEAM_TAIL_EXPORT_ROWS,
  buildProductOptionText,
} from '../SettlementService.js'

const admin = { id: 'a1', role: 'admin' as const }

const batch = {
  id: 'b1',
  batchNo: 'ST20261127000001',
  settleMode: 'manager_only',
  status: 'completed',
}

const settlements = [
  {
    id: 's1',
    settlementNo: 'TTS20261127000001',
    teamKey: 'm1::甲队',
    teamNameSnapshot: '甲队',
    status: 'confirmed',
    netAmountCents: 500,
    adjustmentCents: 0,
    carryInCents: 300,
    carryoutCents: 0,
    paidAmountCents: 0,
    settlementDirection: 'payable',
  },
  {
    id: 's2',
    settlementNo: 'TTS20261127000002',
    teamKey: 'm1::乙队',
    teamNameSnapshot: '乙队',
    status: 'draft',
    netAmountCents: -100,
    adjustmentCents: 0,
    carryInCents: 0,
    carryoutCents: 0,
    paidAmountCents: 0,
    settlementDirection: 'carryover',
  },
]

const items = [
  {
    id: 'i1',
    teamSettlementId: 's1',
    orderId: 'o1',
    teamNameSnapshot: '甲队',
    productNameSnapshot: '产品A',
    orderStatusSnapshot: 'approved',
    kind: 'qualified',
    completedAtSnapshot: '2026-11-26 10:00:00',
    snapshotTailCents: 1300,
    paidTailDeductionCents: 0,
    paidPrepayCents: 500,
    refundedCents: 0,
    offsetRecoveredCents: 0,
    deductionCents: 100,
    netCents: 1200,
    exceptionLabels: '',
  },
  {
    id: 'i2',
    teamSettlementId: 's1',
    orderId: 'o2',
    teamNameSnapshot: '甲队',
    productNameSnapshot: '产品B',
    orderStatusSnapshot: 'rejected',
    kind: 'rejected',
    completedAtSnapshot: '2026-11-26 11:00:00',
    snapshotTailCents: 800,
    paidTailDeductionCents: 200,
    paidPrepayCents: 0,
    refundedCents: 400,
    offsetRecoveredCents: 100,
    deductionCents: 500,
    netCents: -400,
    exceptionLabels: '["缺少佣金快照"]',
  },
  {
    id: 'i3',
    teamSettlementId: 's2',
    orderId: 'o3',
    teamNameSnapshot: '乙队',
    productNameSnapshot: '产品C',
    orderStatusSnapshot: 'rejected',
    kind: 'rejected',
    completedAtSnapshot: '2026-11-26 12:00:00',
    snapshotTailCents: 300,
    paidTailDeductionCents: 0,
    paidPrepayCents: 0,
    refundedCents: 0,
    offsetRecoveredCents: 0,
    deductionCents: 300,
    netCents: -100,
    exceptionLabels: '',
  },
]

const orders = [
  {
    id: 'o1',
    userName: '张三',
    userPhone: '13800001111',
    productName: '产品A',
    optionLabel: '套餐1',
    productPrice: '99.50',
    createdAt: '2026-11-26 09:00:00',
    rejectReason: '',
    deleted: 0,
    remark: '子任务A',
    isCompoundCode: 1,
  },
  {
    // 已删除订单：保留行并备注
    id: 'o2',
    userName: '李四',
    userPhone: '1501',
    productName: '产品B',
    optionLabel: '',
    productPrice: '50',
    createdAt: '2026-11-26 09:30:00',
    rejectReason: '资料不全',
    deleted: 1,
    remark: '',
    isCompoundCode: 0,
  },
  // o3 缺失（物理清理）
]

const prepayRows = [
  { orderId: 'o1', prepayAmountCents: 500 },
  { orderId: 'o2', prepayAmountCents: 0 },
]

const parseCsv = (csv: string): string[][] =>
  csv
    .replace(/^\ufeff/, '')
    .trim()
    .split('\n')
    .map((line) => line.slice(1, -1).split('","'))

describe('buildProductOptionText（产品/选项列）', () => {
  it('选项为空时输出产品名原样', () => {
    expect(buildProductOptionText('产品A', '')).toBe('产品A')
  })

  it('产品名已以「 / 选项」结尾时不重复拼接', () => {
    expect(buildProductOptionText('产品A / 套餐1', '套餐1')).toBe('产品A / 套餐1')
  })

  it('产品名与选项名相同时只输出一段', () => {
    expect(buildProductOptionText('工行养老金-立返', '工行养老金-立返')).toBe('工行养老金-立返')
  })

  it('常规情况拼接成两段', () => {
    expect(buildProductOptionText('产品A', '套餐1')).toBe('产品A / 套餐1')
  })

  it('选项名自身含 " / " 时按精确后缀判断，不误判', () => {
    expect(buildProductOptionText('产品A', '套餐 / 特惠')).toBe('产品A / 套餐 / 特惠')
    expect(buildProductOptionText('产品A / 套餐1', '套餐')).toBe('产品A / 套餐1 / 套餐')
  })
})

describe('exportTeamTailSettlementsCsv（产品/选项列去重）', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
    dataMocks.readSettlementBatch.mockResolvedValue(batch)
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue([settlements[0]])
    dataMocks.listTeamTailSettlementItemsBySettlementIds.mockResolvedValue([
      { ...items[0], productNameSnapshot: '产品A / 套餐1' },
    ])
    dataMocks.readOrdersForTeamTailExport.mockResolvedValue([orders[0]])
    dataMocks.readCommissionSnapshotsForTeamTailExport.mockResolvedValue(prepayRows)
  })

  it('快照已含选项时导出为两段，不再重复追加', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const row = parseCsv(csv).find((cells) => cells[3] === 'o1')!
    expect(row[4]).toBe('产品A / 套餐1')
  })
})

describe('exportTeamTailSettlementsCsv（订单级明细）', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
    dataMocks.readSettlementBatch.mockResolvedValue(batch)
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue(settlements)
    dataMocks.listTeamTailSettlementItemsBySettlementIds.mockResolvedValue(items)
    dataMocks.readOrdersForTeamTailExport.mockResolvedValue(orders)
    dataMocks.readCommissionSnapshotsForTeamTailExport.mockResolvedValue(prepayRows)
  })

  it('首行为口径说明，次行为 22 列固定表头顺序', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    expect(rows[0][0]).toContain('客户信息与订单金额为导出时点回查订单表所得')
    expect(rows[0][0]).toContain('券商备注')
    expect(rows[1]).toEqual([
      '批次号', '快照单号', '团队', '订单号', '产品/选项', '客户姓名', '脱敏手机号',
      '下单时间', '完成时间', '审核结果', '驳回原因', '订单金额', '预付金额', '尾款金额',
      '已付预付', '已付尾款', '已退款', '抵扣回收', '驳回扣减', '本单净额', '备注', '券商备注',
    ])
  })

  it('券商备注仅复合码订单输出，非复合码与缺失订单留空', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    const o1 = rows.find((row) => row[3] === 'o1')!
    const o2 = rows.find((row) => row[3] === 'o2')!
    const o3 = rows.find((row) => row[3] === 'o3')!
    expect(o1[21]).toBe('子任务A')
    expect(o2[21]).toBe('')
    expect(o3[21]).toBe('')

    const subtotalA = rows.find((row) => row[3] === '团队小计' && row[2] === '甲队')!
    expect(subtotalA[21]).toBe('')
  })

  it('订单行数与明细一致，团队小计与全批合计求和正确', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    const orderRows = rows.filter((row) => row[3]?.startsWith('o'))
    expect(orderRows).toHaveLength(3)

    const subtotalA = rows.find((row) => row[3] === '团队小计' && row[2] === '甲队')!
    expect(subtotalA[4]).toBe('共 2 单')
    expect(subtotalA[9]).toBe('合格 1 / 驳回 1 / 未到期 0 / 异常 0')
    expect(subtotalA[11]).toBe('149.50') // 99.50 + 50.00（订单金额，元）
    expect(subtotalA[12]).toBe('5.00') // 预付 500 分
    expect(subtotalA[13]).toBe('21.00') // 尾款 1300 + 800
    expect(subtotalA[14]).toBe('5.00')
    expect(subtotalA[15]).toBe('2.00')
    expect(subtotalA[16]).toBe('4.00')
    expect(subtotalA[17]).toBe('1.00')
    expect(subtotalA[18]).toBe('6.00') // 100 + 500
    expect(subtotalA[19]).toBe('8.00') // 1200 - 400
    expect(subtotalA[20]).toContain('结算状态 已确认')
    expect(subtotalA[20]).toContain('快照净额 5.00')
    expect(subtotalA[20]).toContain('校验通过')
    expect(subtotalA[20]).toContain('明细 8.00 + 调整 0.00 - 抵扣往期 3.00 = 5.00')

    const totalRow = rows.find((row) => row[3] === '合计')!
    expect(totalRow[2]).toBe('全批合计')
    expect(totalRow[4]).toBe('共 3 单')
    expect(totalRow[18]).toBe('9.00') // 100 + 500 + 300
    expect(totalRow[19]).toBe('7.00') // 1200 - 400 - 100
  })

  it('明细净额与快照净额对不上时，小计备注标记「校验不一致」', async () => {
    dataMocks.listTeamTailSettlementsByBatch.mockResolvedValue([
      { ...settlements[0], netAmountCents: 999, adjustmentCents: 0, carryInCents: 300 },
    ])
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    const subtotal = rows.find((row) => row[3] === '团队小计')!
    expect(subtotal[20]).toContain('校验不一致（快照为 9.99）')
    expect(subtotal[20]).toContain('明细 8.00 + 调整 0.00 - 抵扣往期 3.00 = 5.00')
  })

  it('手机号服务端脱敏，不足 7 位输出 -', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    const o1 = rows.find((row) => row[3] === 'o1')!
    const o2 = rows.find((row) => row[3] === 'o2')!
    expect(o1[6]).toBe('138****1111')
    expect(o2[6]).toBe('-')
  })

  it('回查不到订单保留行并标「订单数据缺失」，软删除订单标「订单已删除」', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin)
    const rows = parseCsv(csv)
    const o3 = rows.find((row) => row[3] === 'o3')!
    expect(o3[5]).toBe('')
    expect(o3[6]).toBe('-')
    expect(o3[20]).toBe('订单数据缺失')

    const o2 = rows.find((row) => row[3] === 'o2')!
    expect(o2[20]).toBe('缺少佣金快照、订单已删除')
    expect(o2[10]).toBe('资料不全')
  })

  it('传 settlementId 时只导出该团队，且不含全批合计行', async () => {
    const csv = await service.exportTeamTailSettlementsCsv('b1', admin, { settlementId: 's2' })
    const rows = parseCsv(csv)
    expect(rows.some((row) => row[2] === '乙队')).toBe(true)
    expect(rows.some((row) => row[2] === '甲队')).toBe(false)
    expect(rows.some((row) => row[3] === '合计')).toBe(false)
    expect(rows.some((row) => row[3] === '团队小计')).toBe(true)
  })

  it('超过单次上限时返回业务错误，不截断', async () => {
    dataMocks.listTeamTailSettlementItemsBySettlementIds.mockResolvedValue(
      Array.from({ length: MAX_TEAM_TAIL_EXPORT_ROWS + 1 }, (_, index) => ({
        ...items[0],
        id: `i${index}`,
        orderId: `o${index}`,
      }))
    )
    await expect(service.exportTeamTailSettlementsCsv('b1', admin)).rejects.toThrow(
      `单次导出订单数 ${MAX_TEAM_TAIL_EXPORT_ROWS + 1} 超过上限 ${MAX_TEAM_TAIL_EXPORT_ROWS}`
    )
  })
})
