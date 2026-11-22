import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import { listPayableLedger, listReceivableLedger } from '../platformLedger.js'

describe('platform ledger data layer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('应收按经理/团队汇总，已收只认已确认到账，日期取审核期间', async () => {
    dbMocks.query.mockResolvedValue([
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

    const rows = await listReceivableLedger({
      managerId: 'm1',
      keyword: '金卢比',
      startDate: '2026-10-01',
      endDate: '2026-11-30',
    })

    expect(rows).toHaveLength(1)
    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain('FROM platform_receipts r')
    expect(sql).toContain('GROUP BY r.managerId, r.teamName')
    expect(sql).toContain("r.status = 'confirmed'")
    expect(sql).toContain('MIN(r.periodStart)')
    expect(sql).toContain('MAX(r.periodEnd)')
    // 周期交集筛选，不与应付打款日配对
    expect(sql).toContain('r.periodEnd >= ?')
    expect(sql).toContain('r.periodStart <= ?')
    expect(sql).not.toContain('INSERT')
    expect(sql).not.toContain('UPDATE')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['m1', '2026-10-01', '2026-11-30'])
    )
  })

  it('应付按经理/团队汇总，只统计最后一笔动作为 mark_paid 的预付/尾款', async () => {
    dbMocks.query.mockResolvedValue([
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

    const rows = await listPayableLedger({ startDate: '2026-11-01', endDate: '2026-11-30' })

    expect(rows).toHaveLength(1)
    const sql = String(dbMocks.query.mock.calls[0][0])
    expect(sql).toContain("op.action = 'mark_paid'")
    expect(sql).toContain("cs.settleStage IN ('prepay', 'tail')")
    expect(sql).toContain('NOT EXISTS')
    expect(sql).toContain("cs.settleStage = 'prepay'")
    expect(sql).toContain("cs.settleStage = 'tail'")
    expect(sql).toContain('MIN(op.createdAt)')
    expect(sql).toContain('MAX(op.createdAt)')
    expect(sql).toContain('GROUP BY COALESCE(o.managerId, \'\'), o.teamName')
    expect(sql).not.toContain('INSERT')
    expect(sql).not.toContain('UPDATE')
    expect(dbMocks.query.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['2026-11-01 00:00:00', '2026-11-30 00:00:00'])
    )
  })
})
