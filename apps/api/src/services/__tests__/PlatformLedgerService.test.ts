import { beforeEach, describe, expect, it, vi } from 'vitest'

const dataMocks = vi.hoisted(() => ({
  listReceivableLedger: vi.fn(),
  listPayableLedger: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)

import { PlatformLedgerService } from '../PlatformLedgerService.js'

const admin = { id: 'a1', role: 'admin' as const, name: '管理员A' }
const manager = { id: 'm1', role: 'manager' as const, name: '张经理' }

const service = new PlatformLedgerService()

describe('PlatformLedgerService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dataMocks.listReceivableLedger.mockResolvedValue([])
    dataMocks.listPayableLedger.mockResolvedValue([])
  })

  it('按经理+团队合并应收与应付，各保留自己的日期列，净额=应收应缴−应付', async () => {
    dataMocks.listReceivableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        receiptCount: '2',
        periodStart: '2026-10-01',
        periodEnd: '2026-11-30',
        dueCents: '4000',
        receivedCents: '3000',
        pendingCents: '1000',
      },
    ])
    dataMocks.listPayableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        itemCount: '3',
        amountCents: '1200',
        prepayCents: '500',
        tailCents: '700',
        firstPayDate: '2026-11-03',
        lastPayDate: '2026-11-20',
      },
    ])

    const result = await service.overview({}, admin)

    expect(result.entries).toHaveLength(1)
    const entry = result.entries[0]
    expect(entry.receivable).toMatchObject({
      periodStart: '2026-10-01',
      periodEnd: '2026-11-30',
      dueCents: 4000,
      receivedCents: 3000,
      pendingCents: 1000,
    })
    expect(entry.payable).toMatchObject({
      firstPayDate: '2026-11-03',
      lastPayDate: '2026-11-20',
      amountCents: 1200,
      prepayCents: 500,
      tailCents: 700,
    })
    expect(entry.netCents).toBe(2800)
    // 日期列不强行同日配对：应收是审核期间，应付是打款日范围
    expect(entry.receivable?.periodEnd).not.toBe(entry.payable?.lastPayDate)
  })

  it('只有单边数据时按 0 参与净额，不丢弃行', async () => {
    dataMocks.listReceivableLedger.mockResolvedValue([
      {
        managerId: 'm2',
        managerNameSnapshot: '二队',
        teamName: '金卢比33',
        receiptCount: '1',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        dueCents: '990',
        receivedCents: '0',
        pendingCents: '990',
      },
    ])
    dataMocks.listPayableLedger.mockResolvedValue([
      {
        managerId: 'm3',
        managerNameSnapshot: '三队',
        teamName: '金卢比44',
        itemCount: '1',
        amountCents: '500',
        prepayCents: '500',
        tailCents: '0',
        firstPayDate: '2026-11-10',
        lastPayDate: '2026-11-10',
      },
    ])

    const result = await service.overview({}, admin)

    expect(result.entries).toHaveLength(2)
    const receivableOnly = result.entries.find((entry) => entry.managerId === 'm2')
    const payableOnly = result.entries.find((entry) => entry.managerId === 'm3')
    expect(receivableOnly?.payable).toBeNull()
    expect(receivableOnly?.netCents).toBe(990)
    expect(payableOnly?.receivable).toBeNull()
    expect(payableOnly?.netCents).toBe(-500)
  })

  it('顶部三行分列：应收/应付/净额各自汇总，不合并为单一总额', async () => {
    dataMocks.listReceivableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        receiptCount: '2',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        dueCents: '4000',
        receivedCents: '3000',
        pendingCents: '1000',
      },
    ])
    dataMocks.listPayableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        itemCount: '3',
        amountCents: '1200',
        prepayCents: '500',
        tailCents: '700',
        firstPayDate: '2026-11-03',
        lastPayDate: '2026-11-20',
      },
    ])

    const { summary } = await service.overview({}, admin)

    expect(summary.receivable).toEqual({
      receiptCount: 2,
      dueCents: 4000,
      receivedCents: 3000,
      pendingCents: 1000,
    })
    expect(summary.payable).toEqual({
      itemCount: 3,
      amountCents: 1200,
      prepayCents: 500,
      tailCents: 700,
    })
    expect(summary.netCents).toBe(2800)
  })

  it('导出按来源拆分：应收与应付各自一份 CSV', async () => {
    dataMocks.listReceivableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        receiptCount: '2',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        dueCents: '4000',
        receivedCents: '3000',
        pendingCents: '1000',
      },
    ])
    dataMocks.listPayableLedger.mockResolvedValue([
      {
        managerId: 'm1',
        managerNameSnapshot: '一队',
        teamName: '金卢比22',
        itemCount: '3',
        amountCents: '1200',
        prepayCents: '500',
        tailCents: '700',
        firstPayDate: '2026-11-03',
        lastPayDate: '2026-11-20',
      },
    ])

    const receivableCsv = await service.exportCsv({}, 'receivable', admin)
    const payableCsv = await service.exportCsv({}, 'payable', admin)

    expect(receivableCsv.startsWith('\uFEFF')).toBe(true)
    expect(receivableCsv).toContain('"应缴(元)"')
    expect(receivableCsv).toContain('"待收(元)"')
    expect(receivableCsv).not.toContain('"应付合计(元)"')

    expect(payableCsv.startsWith('\uFEFF')).toBe(true)
    expect(payableCsv).toContain('"预付(元)"')
    expect(payableCsv).toContain('"尾款(元)"')
    expect(payableCsv).not.toContain('"待收(元)"')
  })

  it('仅管理员可查看与导出', async () => {
    await expect(service.overview({}, manager)).rejects.toMatchObject({ statusCode: 403 })
    await expect(service.exportCsv({}, 'receivable', manager)).rejects.toMatchObject({
      statusCode: 403,
    })
    expect(dataMocks.listReceivableLedger).not.toHaveBeenCalled()
    expect(dataMocks.listPayableLedger).not.toHaveBeenCalled()
  })

  it('日期区间倒置时拒绝查询', async () => {
    await expect(
      service.overview({ startDate: '2026-11-30', endDate: '2026-11-01' }, admin)
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(dataMocks.listReceivableLedger).not.toHaveBeenCalled()
  })
})
