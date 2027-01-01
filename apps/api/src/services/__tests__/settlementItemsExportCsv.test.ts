import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  listSettlementItemsForExport: vi.fn(),
  listSettlementItems: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import { SettlementService } from '../SettlementService.js'

const admin = { id: 'a1', role: 'admin' as const }

/** 把流式分块拼回完整 CSV，模拟控制器逐块写响应体 */
const collectCsv = async (chunks: AsyncIterable<string>): Promise<string> => {
  let csv = ''
  for await (const chunk of chunks) csv += chunk
  return csv
}

const csvRows = (csv: string): string[] =>
  csv.replace(/^\ufeff/, '').split('\r\n').filter((line) => line !== '')

const itemRow = (index: number) => ({
  id: `i${index}`,
  batchId: 'b1',
  batchNo: 'ST20261127000001',
  managerId: 'm1',
  orderId: `o${index}`,
  commissionId: `c${index}`,
  userId: `u${index}`,
  payeeNameSnapshot: '张三',
  payeePhoneSnapshot: '13800001111',
  payeeAccountSnapshot: '6222000000000000',
  productNameSnapshot: '产品A',
  grossAmountCents: 9950,
  feeCents: 0,
  payableAmountCents: 9950,
  paidAmountCents: 0,
  status: 'pending',
  paymentMethod: '',
  payoutVoucherNo: '',
  paidAt: null,
  paidBy: '',
  confirmedAt: null,
  confirmedBy: '',
  failureReason: '',
  cancelReason: '',
  active: 1,
  createdAt: '2026-11-27 10:00:00',
  updatedAt: '2026-11-27 10:00:00',
  accountingPeriod: null,
  adjustedAmountCents: 0,
  isBackfill: 0,
})

describe('exportItemsCsv（全量导出，不再静默截断）', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('超过旧版 5000 条上限时分批读完全量，行数不丢', async () => {
    const total = 5230
    // 模拟 keyset 游标：游标即上一批最后一行的 id
    dataMocks.listSettlementItemsForExport.mockImplementation(
      async (
        _params: unknown,
        cursor: { id: string } | null,
        limit: number
      ) => {
        const start = cursor ? Number(cursor.id.slice(1)) + 1 : 0
        return Array.from({ length: Math.min(limit, total - start) }, (_, offset) =>
          itemRow(start + offset)
        )
      }
    )

    const csv = await collectCsv(await service.exportItemsCsv({}, admin))
    const rows = csvRows(csv)

    expect(rows).toHaveLength(total + 1)
    expect(rows[0]).toContain('"批次号"')
    expect(rows[rows.length - 1]).toContain(`"o${total - 1}"`)
    expect(csv).not.toContain('#导出中断')
    // 首批无游标，其后按上一批末行 id 递进
    expect(dataMocks.listSettlementItemsForExport.mock.calls.length).toBeGreaterThan(1)
    expect(dataMocks.listSettlementItemsForExport.mock.calls[0][1]).toBeNull()
    expect(dataMocks.listSettlementItemsForExport.mock.calls[1][1]).toEqual({
      createdAt: '2026-11-27 10:00:00',
      id: 'i499',
    })
  })

  it('按批产出文本块，不一次性拼成整串', async () => {
    const total = 1200
    dataMocks.listSettlementItemsForExport.mockImplementation(
      async (_params: unknown, cursor: { id: string } | null, limit: number) => {
        const start = cursor ? Number(cursor.id.slice(1)) + 1 : 0
        return Array.from({ length: Math.min(limit, total - start) }, (_, offset) =>
          itemRow(start + offset)
        )
      }
    )

    const chunks: string[] = []
    for await (const chunk of await service.exportItemsCsv({}, admin)) chunks.push(chunk)

    expect(chunks.length).toBe(3)
    expect(csvRows(chunks.join(''))).toHaveLength(total + 1)
  })

  it('无数据时导出带 BOM 的纯表头 CSV', async () => {
    dataMocks.listSettlementItemsForExport.mockResolvedValue([])

    const csv = await collectCsv(await service.exportItemsCsv({}, admin))

    expect(csv.startsWith('\ufeff')).toBe(true)
    expect(csvRows(csv)).toHaveLength(1)
  })
})

describe('exportItemsCsv（公式注入中和与原有转义）', () => {
  const service = new SettlementService()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('姓名/收款账号/产品等用户可控单元格以危险字符开头时前置单引号', async () => {
    const dangers = ['=1+1', '+8613800000000', '-2+3', '@SUM(A1)', '\t=cmd', '\r=cmd']
    dataMocks.listSettlementItemsForExport.mockResolvedValue(
      dangers.map((value, index) => ({
        ...itemRow(index),
        payeeNameSnapshot: value,
        payeeAccountSnapshot: value,
        productNameSnapshot: value,
      }))
    )

    const csv = await collectCsv(await service.exportItemsCsv({}, admin))

    for (const value of dangers) {
      expect(csv).toContain(`"'${value}"`)
    }
    // 数据库原值不变：服务层只改导出文本，不回写
    expect(csv).not.toContain('undefined')
  })

  it('保留原有双引号转义与固定列顺序', async () => {
    dataMocks.listSettlementItemsForExport.mockResolvedValue([
      { ...itemRow(0), productNameSnapshot: '产品A "特惠"' },
    ])

    const rows = csvRows(await collectCsv(await service.exportItemsCsv({}, admin)))

    expect(rows[0]).toBe(
      [
        '"批次号"', '"订单号"', '"用户姓名"', '"手机号"', '"收款账号"', '"产品"',
        '"订单金额(元)"', '"差价(元)"', '"应付金额(元)"', '"已付金额(元)"', '"明细状态"',
        '"打款方式"', '"打款凭证号"', '"打款时间"', '"到账确认时间"',
      ].join(',')
    )
    expect(rows[1].split(',')[5]).toBe('"产品A ""特惠"""')
    // 手机号仍脱敏
    expect(rows[1].split(',')[3]).toBe('"138****1111"')
  })
})
