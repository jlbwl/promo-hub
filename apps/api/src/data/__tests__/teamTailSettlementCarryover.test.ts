import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  generateTeamTailSettlementDrafts,
  TEAM_TAIL_SETTLEMENT_STATUS,
} from '../teamTailSettlement.js'
import type { SettlementBatchRow } from '../settlement.js'
import type { TeamTailPreviewResult } from '../teamTailPreview.js'

const batch: SettlementBatchRow = {
  id: 'b2',
  batchNo: 'JS20261220001',
  status: 'completed',
  settleMode: 'manager_only',
  managerId: 'm1',
  managerNameSnapshot: '经理A',
  completedAt: '2026-12-20 10:00:00',
  fundingConfirmedAt: '2026-12-20 09:00:00',
  createdAt: '2026-12-20 09:30:00',
} as SettlementBatchRow

function preview(): TeamTailPreviewResult {
  return {
    batch,
    teams: [
      {
        teamKey: 'm1::团队A',
        managerId: 'm1',
        teamName: '团队A',
        orderCount: 1,
        qualifiedCount: 1,
        qualifiedTailCents: 1000,
        paidTailDeductionCents: 200,
        rejectedCount: 1,
        rejectedPaidPrepayCents: 300,
        rejectedPaidTailCents: 0,
        refundedCents: 100,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        rejectedDeductionCents: 200,
        pendingCount: 0,
        pendingTailCents: 0,
        exceptionCount: 0,
        preCarryNetAmountCents: 600,
        carryInCents: 0,
        carryInSources: [],
        netAmountCents: 600,
        settlementDirection: 'payable',
        carryoverCents: 0,
      },
    ],
    orders: [
      {
        orderId: 'o1',
        teamKey: 'm1::团队A',
        managerId: 'm1',
        teamName: '团队A',
        productName: '产品1',
        orderStatus: 'approved',
        completedAt: '2026-12-20 12:00:00',
        kind: 'qualified',
        snapshotTailCents: 1000,
        paidTailDeductionCents: 200,
        qualifiedTailCents: 800,
        paidPrepayCents: 0,
        rejectedPaidTailCents: 0,
        refundedCents: 0,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        deductionCents: 0,
        netCents: 800,
        pendingTailCents: 0,
        exceptionLabels: [],
      },
      {
        orderId: 'r1',
        teamKey: 'm1::团队A',
        managerId: 'm1',
        teamName: '团队A',
        productName: '产品2',
        orderStatus: 'rejected',
        completedAt: null,
        kind: 'rejected',
        snapshotTailCents: 0,
        paidTailDeductionCents: 0,
        qualifiedTailCents: 0,
        paidPrepayCents: 300,
        rejectedPaidTailCents: 0,
        refundedCents: 100,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        deductionCents: 200,
        netCents: -200,
        pendingTailCents: 0,
        exceptionLabels: [],
      },
    ],
    totals: {
      teamCount: 1,
      orderCount: 2,
      qualifiedCount: 1,
      qualifiedTailCents: 1000,
      paidTailDeductionCents: 200,
      rejectedCount: 1,
      rejectedPaidPrepayCents: 300,
      rejectedPaidTailCents: 0,
      refundedCents: 100,
      offsetRecoveredCents: 0,
      rejectedDeductionCents: 200,
      pendingCount: 0,
      pendingTailCents: 0,
      exceptionCount: 0,
      carryInCents: 0,
      netAmountCents: 600,
    },
    generatedAt: '2026-12-20 10:00:00',
  } as TeamTailPreviewResult
}

interface SourceRow {
  settlementId: string
  settlementNo: string
  amountCents: number
}

function makeConn(options: { existing?: boolean; sources?: SourceRow[] } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = []
  const conn = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      if (sql.startsWith('SELECT id FROM settlement_batches')) return [[]]
      if (sql.startsWith('SELECT id FROM team_tail_settlements')) {
        return [options.existing ? [{ id: 'existing' }] : []]
      }
      if (sql.includes("s.carryoverStatus = 'pending'")) {
        return [options.sources || []]
      }
      if (sql.includes('FROM team_tail_settlement_carryover_links')) return [[]]
      if (sql.startsWith("UPDATE team_tail_settlements") && sql.includes("'used'")) {
        return [{ affectedRows: 1 }]
      }
      if (sql.startsWith('SELECT * FROM team_tail_settlements')) return [[]]
      return [{}]
    },
  }
  return { conn, calls }
}

function insertedHeader(calls: Array<{ sql: string; params: unknown[] }>) {
  const call = calls.find((item) => item.sql.startsWith('INSERT INTO team_tail_settlements ('))
  if (!call) throw new Error('未写入单头')
  const columns = call.sql
    .slice(call.sql.indexOf('(') + 1, call.sql.indexOf(')'))
    .split(',')
    .map((column) => column.trim())
  const values = Object.fromEntries(columns.map((column, index) => [column, call.params[index]]))
  return values as Record<string, unknown>
}

async function generate(options: { existing?: boolean; sources?: SourceRow[] }) {
  const { conn, calls } = makeConn(options)
  dbMocks.withTransaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(conn))
  const result = await generateTeamTailSettlementDrafts({
    batch,
    preview: preview(),
    operator: { id: 'admin1', name: '管理员A' },
  })
  return { result, calls }
}

describe('P4 挂账自动带入下期', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('下期净额 600，抵扣 200 挂账后应付 400，并写关联+标记来源已使用', async () => {
    const { result, calls } = await generate({
      sources: [{ settlementId: 'src1', settlementNo: 'TTS20261101000001', amountCents: 200 }],
    })
    const header = insertedHeader(calls)
    expect(header.carryInCents).toBe(200)
    expect(header.netAmountCents).toBe(400)
    expect(header.settlementDirection).toBe('payable')
    expect(header.carryoverCents).toBe(0)
    expect(String(header.carryInSourceSummary)).toContain('TTS20261101000001:2.00')
    expect(result.createdCount).toBe(1)

    const linkInsert = calls.find((item) =>
      item.sql.startsWith('INSERT INTO team_tail_settlement_carryover_links')
    )
    expect(linkInsert?.params).toEqual([
      expect.stringContaining('ttscl_'),
      'src1',
      header.id,
      200,
    ])
    const sourceUpdate = calls.find(
      (item) => item.sql.includes("carryoverStatus = 'used'") && item.params[2] === 'src1'
    )
    expect(sourceUpdate).toBeTruthy()
  })

  it('挂账恰好抵成 0：净额 0，方向 payable，后续确认走 no_payment', async () => {
    const { calls } = await generate({
      sources: [{ settlementId: 'src1', settlementNo: 'TTS-A', amountCents: 600 }],
    })
    const header = insertedHeader(calls)
    expect(header.carryInCents).toBe(600)
    expect(header.netAmountCents).toBe(0)
    expect(header.settlementDirection).toBe('payable')
    expect(header.carryoverCents).toBe(0)
    expect(header.status).toBe(TEAM_TAIL_SETTLEMENT_STATUS.DRAFT)
  })

  it('连续为负：本期 600 抵扣 900 后剩 -300，继续挂账结转', async () => {
    const { calls } = await generate({
      sources: [
        { settlementId: 'src1', settlementNo: 'TTS-A', amountCents: 500 },
        { settlementId: 'src2', settlementNo: 'TTS-B', amountCents: 400 },
      ],
    })
    const header = insertedHeader(calls)
    expect(header.carryInCents).toBe(900)
    expect(header.netAmountCents).toBe(-300)
    expect(header.settlementDirection).toBe('carryover')
    expect(header.carryoverCents).toBe(300)
    expect(
      calls.filter((item) =>
        item.sql.startsWith('INSERT INTO team_tail_settlement_carryover_links')
      )
    ).toHaveLength(2)
  })

  it('同团队已存在结算单：直接跳过并回报原因，不重复抵扣', async () => {
    const { result, calls } = await generate({
      existing: true,
      sources: [{ settlementId: 'src1', settlementNo: 'TTS-A', amountCents: 200 }],
    })
    expect(result.createdCount).toBe(0)
    expect(result.existingCount).toBe(1)
    expect(result.skippedTeams).toEqual([
      { teamKey: 'm1::团队A', teamName: '团队A', reason: 'existing' },
    ])
    expect(calls.some((item) => item.sql.startsWith('INSERT INTO team_tail_settlements ('))).toBe(
      false
    )
    expect(
      calls.some((item) => item.sql.startsWith('UPDATE team_tail_settlements') && item.sql.includes("'used'"))
    ).toBe(false)
  })
})
