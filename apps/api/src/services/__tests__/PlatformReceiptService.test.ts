import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  readManager: vi.fn(),
  readPlatformReceipt: vi.fn(),
  readPlatformReceiptByPeriod: vi.fn(),
  listPlatformReceipts: vi.fn(),
  listPlatformReceiptsForExport: vi.fn(),
  listPlatformReceiptAdjustments: vi.fn(),
  readPlatformReceiptVouchers: vi.fn(),
  computeManagerDueAmount: vi.fn(),
  insertPlatformReceipt: vi.fn(),
  adjustPlatformReceiptAmount: vi.fn(),
  recalculatePlatformReceiptDue: vi.fn(),
  registerPlatformReceiptPayment: vi.fn(),
  reviewPlatformReceipt: vi.fn(),
  insertSettlementVoucher: vi.fn(),
  readSettlementVoucher: vi.fn(),
  readSettlementVoucherByHash: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import { PlatformReceiptService } from '../PlatformReceiptService.js'

const admin = { id: 'a1', role: 'admin' as const, name: '管理员A' }
const manager = { id: 'm1', role: 'manager' as const, name: '张经理' }
const otherManager = { id: 'm2', role: 'manager' as const, name: '李经理' }

const receiptRow = {
  id: 'rcp_1',
  receiptNo: 'SK202611220001',
  managerId: 'm1',
  managerNameSnapshot: '一队',
  teamName: '金卢比22',
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
  periodKey: '2026-11-01_2026-11-30',
  systemDueAmountCents: '1990',
  grossAmountCents: '1990',
  refundAmountCents: '0',
  reversalAmountCents: '0',
  offsetAmountCents: '0',
  dueAmountCents: '1990',
  orderCount: '2',
  status: 'unregistered',
  paidAmountCents: null,
  paidAccount: '',
  paidVoucherNo: '',
  voucherId: '',
  registeredBy: '',
  registeredAt: null,
  confirmedBy: '',
  confirmedAt: null,
  reviewRemark: '',
  remark: '',
  idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
  createdBy: 'a1',
  createdAt: '2026-11-22 10:00:00',
  updatedAt: '2026-11-22 10:00:00',
  version: 1,
}

const service = new PlatformReceiptService()

/** 把流式 CSV 分块拼回完整文件，模拟控制器逐块写响应体 */
const collectCsv = async (chunks: AsyncIterable<string>): Promise<string> => {
  let csv = ''
  for await (const chunk of chunks) csv += chunk
  return csv
}

describe('PlatformReceiptService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dataMocks.readPlatformReceipt.mockResolvedValue(receiptRow)
    dataMocks.listPlatformReceiptAdjustments.mockResolvedValue([])
    dataMocks.readPlatformReceiptVouchers.mockResolvedValue([])
  })

  it('新建应收单由系统按审核通过订单计算应缴，默认应缴未登记', async () => {
    dataMocks.readPlatformReceiptByPeriod.mockResolvedValue(null)
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '一队', teamName: '金卢比22' })
    dataMocks.computeManagerDueAmount.mockResolvedValue({
      amountCents: 1990,
      orderCount: 2,
      grossAmountCents: 2490,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
    })
    dataMocks.insertPlatformReceipt.mockResolvedValue({ ok: true })

    const result = await service.ensureReceipt(
      { managerId: 'm1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
      admin
    )

    const insertInput = dataMocks.insertPlatformReceipt.mock.calls[0][0]
    expect(insertInput).toMatchObject({
      managerId: 'm1',
      systemDueAmountCents: 1990,
      grossAmountCents: 2490,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
      orderCount: 2,
      idempotencyKey: 'receipt:m1:2026-11-01:2026-11-30',
    })
    expect(result.replayed).toBe(false)
    expect((result.receipt as { status: string }).status).toBe('unregistered')
    expect((result.receipt as { statusText: string }).statusText).toBe('应缴未登记')
    expect((result.receipt as { paidAmountCents: number | null }).paidAmountCents).toBeNull()
  })

  it('同经理同周期已存在时幂等返回原单，不重复创建', async () => {
    dataMocks.readPlatformReceiptByPeriod.mockResolvedValue(receiptRow)

    const result = await service.ensureReceipt(
      { managerId: 'm1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
      admin
    )

    expect(result.replayed).toBe(true)
    expect(dataMocks.insertPlatformReceipt).not.toHaveBeenCalled()
    expect(dataMocks.computeManagerDueAmount).not.toHaveBeenCalled()
  })

  it('周期与已有应收单重叠时返回 409（RECEIPT_PERIOD_OVERLAP），文案带已有周期', async () => {
    dataMocks.readPlatformReceiptByPeriod.mockResolvedValue(null)
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '一队', teamName: '金卢比22' })
    dataMocks.computeManagerDueAmount.mockResolvedValue({
      amountCents: 1990,
      orderCount: 2,
      grossAmountCents: 1990,
      refundAmountCents: 0,
      reversalAmountCents: 0,
      offsetAmountCents: 0,
    })
    dataMocks.insertPlatformReceipt.mockResolvedValue({
      ok: false,
      reason: 'DUPLICATE_OVERLAP',
      conflict: {
        receiptNo: 'SK202611220001',
        periodStart: '2026-11-15',
        periodEnd: '2026-12-14',
      },
    })

    await expect(
      service.ensureReceipt(
        { managerId: 'm1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
        admin
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'RECEIPT_PERIOD_OVERLAP', conflictReceiptNo: 'SK202611220001' },
      message: expect.stringContaining('2026-11-15～2026-12-14'),
    })
  })

  it('并发穿透后事务内判定精确周期重复时返回 409（RECEIPT_EXISTS）', async () => {
    dataMocks.readPlatformReceiptByPeriod.mockResolvedValue(null)
    dataMocks.readManager.mockResolvedValue({ id: 'm1', name: '一队', teamName: '金卢比22' })
    dataMocks.computeManagerDueAmount.mockResolvedValue({
      amountCents: 1990,
      orderCount: 2,
      grossAmountCents: 1990,
      refundAmountCents: 0,
      reversalAmountCents: 0,
      offsetAmountCents: 0,
    })
    dataMocks.insertPlatformReceipt.mockResolvedValue({ ok: false, reason: 'DUPLICATE_PERIOD' })

    await expect(
      service.ensureReceipt(
        { managerId: 'm1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
        admin
      )
    ).rejects.toMatchObject({ statusCode: 409, details: { reason: 'RECEIPT_EXISTS' } })
  })

  it('经理不能新建应收单', async () => {
    await expect(
      service.ensureReceipt(
        { managerId: 'm1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
        manager
      )
    ).rejects.toMatchObject({ statusCode: 403 })
    expect(dataMocks.insertPlatformReceipt).not.toHaveBeenCalled()
  })

  it('人工调整金额记录操作人并返回最新留痕', async () => {
    dataMocks.adjustPlatformReceiptAmount.mockResolvedValue({
      ok: true,
      changed: true,
      fromAmountCents: 1990,
    })

    const result = await service.adjustAmount(
      'rcp_1',
      { amount: '15.00', remark: '核对后下调' },
      admin
    )

    const input = dataMocks.adjustPlatformReceiptAmount.mock.calls[0][0]
    expect(input).toMatchObject({
      receiptId: 'rcp_1',
      toAmountCents: 1500,
      operatorId: 'a1',
      operatorName: '管理员A',
      remark: '核对后下调',
    })
    expect(result.changed).toBe(true)
  })

  it('未填备注时留痕默认写入当前净应收口径说明', async () => {
    dataMocks.adjustPlatformReceiptAmount.mockResolvedValue({
      ok: true,
      changed: true,
      fromAmountCents: 1990,
    })

    await service.adjustAmount('rcp_1', { amount: '15.00' }, admin)

    const input = dataMocks.adjustPlatformReceiptAmount.mock.calls[0][0]
    expect(input.remark).toContain('当前净应收')
    expect(input.remark).toContain('含周期后发生的退款、冲正与抵扣')
  })

  it('已登记待确认时不允许调整金额（409）', async () => {
    dataMocks.adjustPlatformReceiptAmount.mockResolvedValue({
      ok: false,
      reason: 'STATUS_CONFLICT',
    })

    await expect(service.adjustAmount('rcp_1', { amount: '15.00' }, admin)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'RECEIPT_NOT_UNREGISTERED' },
    })
  })

  it('登记金额必须等于应缴：多付被拒绝并给出差额（409）', async () => {
    await expect(
      service.registerPayment(
        'rcp_1',
        { amount: '20.00', paidAccount: '招商银行 6222' },
        manager
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'AMOUNT_MISMATCH', diffAmountCents: 10 },
    })
    expect(dataMocks.registerPlatformReceiptPayment).not.toHaveBeenCalled()
  })

  it('登记金额必须等于应缴：少付同样被拒绝（409）', async () => {
    await expect(
      service.registerPayment(
        'rcp_1',
        { amount: '10.00', paidAccount: '招商银行 6222' },
        manager
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'AMOUNT_MISMATCH', diffAmountCents: -990 },
    })
    expect(dataMocks.registerPlatformReceiptPayment).not.toHaveBeenCalled()
  })

  it('经理不能登记其他经理的应收单（403）', async () => {
    await expect(
      service.registerPayment(
        'rcp_1',
        { amount: '19.90', paidAccount: '招商银行 6222' },
        otherManager
      )
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('登记付款成功进入已登记待确认，不直接视为到账', async () => {
    dataMocks.registerPlatformReceiptPayment.mockResolvedValue(true)
    dataMocks.readPlatformReceipt
      .mockResolvedValueOnce(receiptRow)
      .mockResolvedValueOnce({
        ...receiptRow,
        status: 'registered',
        paidAmountCents: '1990',
        paidAccount: '招商银行 6222',
      })

    const result = await service.registerPayment(
      'rcp_1',
      { amount: '19.90', paidAccount: '招商银行 6222' },
      manager
    )

    expect(dataMocks.registerPlatformReceiptPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptId: 'rcp_1',
        amountCents: 1990,
        paidAccount: '招商银行 6222',
        operatorId: 'm1',
      })
    )
    expect((result.receipt as { status: string }).status).toBe('registered')
    expect((result.receipt as { statusText: string }).statusText).toBe('已登记待确认')
  })

  it('驳回必须填写原因，确认到账只允许已登记状态', async () => {
    await expect(service.reviewPayment('rcp_1', 'reject', '  ', admin)).rejects.toMatchObject({
      statusCode: 400,
    })

    dataMocks.readPlatformReceipt.mockResolvedValue({ ...receiptRow, status: 'unregistered' })
    await expect(service.reviewPayment('rcp_1', 'approve', '', admin)).rejects.toMatchObject({
      statusCode: 409,
      details: { reason: 'INVALID_RECEIPT_STATUS' },
    })
    expect(dataMocks.reviewPlatformReceipt).not.toHaveBeenCalled()
  })

  it('重算按新口径传递全额/退款/冲正/抵扣', async () => {
    dataMocks.computeManagerDueAmount.mockResolvedValue({
      amountCents: 2440,
      orderCount: 3,
      grossAmountCents: 2970,
      refundAmountCents: 400,
      reversalAmountCents: 100,
      offsetAmountCents: 30,
    })
    dataMocks.recalculatePlatformReceiptDue.mockResolvedValue({
      ok: true,
      changed: true,
      fromAmountCents: 1990,
      toAmountCents: 2440,
    })

    await service.recalculate('rcp_1', admin)

    expect(dataMocks.computeManagerDueAmount).toHaveBeenCalledWith({
      managerId: 'm1',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    })
    expect(dataMocks.recalculatePlatformReceiptDue).toHaveBeenCalledWith(
      expect.objectContaining({
        grossAmountCents: 2970,
        refundAmountCents: 400,
        reversalAmountCents: 100,
        offsetAmountCents: 30,
      })
    )
  })

  it('导出 CSV 含全额/退款/冲正/抵扣/应缴/已收/状态列且带 BOM', async () => {
    dataMocks.listPlatformReceiptsForExport.mockResolvedValue([
      {
        ...receiptRow,
        status: 'registered',
        paidAmountCents: '1990',
        offsetAmountCents: '30',
      },
    ])

    const csv = await collectCsv(await service.exportCsv({}, admin))

    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"收款单号"')
    expect(csv).toContain('"渠道价合计(元)"')
    expect(csv).toContain('"退款冲减(元)"')
    expect(csv).toContain('"冲正冲减(元)"')
    expect(csv).toContain('"抵扣冲减(元)"')
    // 金额口径落定为「当前净应收」，表头显式标注
    expect(csv).toContain('"当前净应收(元)"')
    expect(csv).toContain('"系统应缴(生成时快照,元)"')
    expect(csv).toContain('"已收金额(元)"')
    expect(csv).toContain('"已登记待确认"')
    expect(csv).toContain('"0.30"')
    expect(csv).toContain('"19.90"')
  })

  it('导出超过旧版 5000 条上限时分批读完全量，不静默缺行', async () => {
    const total = 5230
    dataMocks.listPlatformReceiptsForExport.mockImplementation(
      async (_params: unknown, cursor: { id: string } | null, limit: number) => {
        const start = cursor ? Number(cursor.id.replace('rcp_', '')) + 1 : 0
        return Array.from({ length: Math.min(limit, total - start) }, (_, offset) => {
          const index = start + offset
          return {
            ...receiptRow,
            id: `rcp_${index}`,
            receiptNo: `SK20261122${String(index).padStart(4, '0')}`,
          }
        })
      }
    )

    const chunks: string[] = []
    for await (const chunk of await service.exportCsv({}, admin)) chunks.push(chunk)
    const rows = chunks
      .join('')
      .replace(/^\uFEFF/, '')
      .split('\r\n')
      .filter((line) => line !== '')

    expect(rows).toHaveLength(total + 1)
    expect(rows[0]).toContain('"当前净应收(元)"')
    expect(rows[rows.length - 1]).toContain(`"SK20261122${String(total - 1).padStart(4, '0')}"`)
    expect(chunks.length).toBeGreaterThan(1)
    expect(dataMocks.listPlatformReceiptsForExport.mock.calls[0][1]).toBeNull()
  })

  it('备注/付款账户等用户可控单元格以危险字符开头时前置单引号，原有转义与列序不变', async () => {
    dataMocks.listPlatformReceiptsForExport.mockResolvedValue([
      {
        ...receiptRow,
        paidAccount: '=HYPERLINK("http://evil")',
        paidVoucherNo: '@SUM(A1)',
        remark: '+86 转账',
      },
    ])

    const csv = await collectCsv(await service.exportCsv({}, admin))
    const rows = csv.replace(/^\uFEFF/, '').split('\r\n').filter((line) => line !== '')

    expect(rows[0]).toBe(
      [
        '"收款单号"', '"经理"', '"团队"', '"周期开始"', '"周期结束"', '"订单数"',
        '"渠道价合计(元)"', '"退款冲减(元)"', '"冲正冲减(元)"', '"抵扣冲减(元)"',
        '"系统应缴(生成时快照,元)"', '"当前净应收(元)"', '"已收金额(元)"', '"状态"',
        '"付款账户"', '"付款凭证号"', '"登记时间"', '"确认时间"', '"备注"',
      ].join(',')
    )
    const cells = rows[1].split(',')
    expect(cells[14]).toBe(`"'=HYPERLINK(""http://evil"")"`)
    expect(cells[15]).toBe(`"'@SUM(A1)"`)
    expect(cells[18]).toBe(`"'+86 转账"`)
  })

  it('下载凭证必须是 receipt_funding 作用域', async () => {
    dataMocks.readSettlementVoucher.mockResolvedValue({
      id: 'v1',
      scope: 'batch_funding',
      batchId: 'b1',
      storageKey: 'a.jpg',
      fileName: 'a.jpg',
      mime: 'image/jpeg',
    })

    await expect(service.getVoucherForDownload('v1', admin)).rejects.toMatchObject({
      statusCode: 404,
    })
  })
})
