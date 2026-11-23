import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  computeTeamTailCarryoverAnomalies,
  readTeamTailCarryoverHealth,
  type TeamTailCarryoverHealthSource,
  type TeamTailSettlementRecord,
} from '../teamTailSettlement.js'
import type { SettlementBatchRow } from '../settlement.js'

const TARGET_PERIOD = '2026-11-23 10:28:49'

function settlement(overrides: Partial<TeamTailSettlementRecord> = {}): TeamTailSettlementRecord {
  return {
    id: 'tts_target',
    settlementNo: 'TTS2026112310290801D0PL',
    sourceBatchId: 'b2',
    managerId: 'm1',
    managerNameSnapshot: '经理A',
    teamKey: 'm1::金卢比22',
    teamNameSnapshot: '金卢比22',
    status: 'paid',
    calcVersion: 'v1',
    orderCount: 2,
    qualifiedCount: 2,
    rejectedCount: 0,
    pendingCount: 0,
    exceptionCount: 0,
    qualifiedTailCents: 3840,
    paidTailDeductionCents: 0,
    rejectedPaidPrepayCents: 0,
    rejectedPaidTailCents: 0,
    refundedCents: 0,
    reversalCents: 0,
    offsetRecoveredCents: 0,
    rejectedDeductionCents: 0,
    pendingTailCents: 0,
    netAmountCents: 3840,
    settlementDirection: 'payable',
    carryoverCents: 0,
    carryInCents: 0,
    carryInSourceSummary: '',
    carryoverUsedBySettlementId: '',
    carryoverUsedBySettlementNo: '',
    carryoverUsedAt: null,
    adjustmentCents: 0,
    recalcCount: 0,
    calculatedBy: 'admin',
    calculatedAt: '2026-11-23 10:29:08',
    lastRecalculatedBy: '',
    lastRecalculatedAt: null,
    confirmedBy: 'admin',
    confirmedAt: '2026-11-23 10:31:36',
    paidBy: 'admin',
    paidAt: '2026-11-23 10:32:32',
    paidAmountCents: 3840,
    voucherId: '',
    voucherNo: '',
    payRemark: '',
    carryoverMemo: '',
    carryoverStatus: '',
    remark: '',
    createdAt: '2026-11-23 10:29:08',
    updatedAt: '2026-11-23 10:32:32',
    ...overrides,
  }
}

function source(
  overrides: Partial<TeamTailCarryoverHealthSource & { teamKey: string }> = {}
): TeamTailCarryoverHealthSource & { teamKey: string } {
  return {
    teamKey: 'm1::金卢比22',
    settlementId: 'tts_src',
    settlementNo: 'TTS2026112310232601J8WF',
    sourceBatchNo: 'ST20261123000001',
    periodAt: '2026-11-23 07:20:47',
    amountCents: 60,
    status: 'confirmed',
    ...overrides,
  }
}

describe('团队尾款挂账只读体检', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('命中：本期 carryInCents=0 且存在同团队更早 pending 挂账时告警', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [settlement()],
      sources: [source()],
      linkedTargetIds: [],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies).toHaveLength(1)
    expect(anomalies[0].settlementNo).toBe('TTS2026112310290801D0PL')
    expect(anomalies[0].sources).toEqual([
      {
        settlementId: 'tts_src',
        settlementNo: 'TTS2026112310232601J8WF',
        sourceBatchNo: 'ST20261123000001',
        periodAt: '2026-11-23 07:20:47',
        amountCents: 60,
        status: 'confirmed',
      },
    ])
  })

  it('不误报：已正常抵扣（carryInCents>0 且有抵扣关联）的单不告警', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [settlement({ carryInCents: 200, netAmountCents: 3640 })],
      sources: [source({ amountCents: 200 })],
      linkedTargetIds: ['tts_target'],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies).toEqual([])
  })

  it('不误报：carryInCents>0 即视为已抵扣，即使关联查询缺失也不告警', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [settlement({ carryInCents: 60, netAmountCents: 3780 })],
      sources: [source()],
      linkedTargetIds: [],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies).toEqual([])
  })

  it('不误报：来源业务时间不早于本期时不告警', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [settlement()],
      sources: [
        source({ settlementId: 'same', periodAt: TARGET_PERIOD }),
        source({ settlementId: 'later', periodAt: '2026-11-23 12:00:00' }),
      ],
      linkedTargetIds: [],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies).toEqual([])
  })

  it('不误报：不同团队的更早挂账不告警', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [settlement()],
      sources: [source({ teamKey: 'm1::其他团队' })],
      linkedTargetIds: [],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies).toEqual([])
  })

  it('多单混合：只返回真正命中的结算单', () => {
    const anomalies = computeTeamTailCarryoverAnomalies({
      settlements: [
        settlement(),
        settlement({
          id: 'tts_ok',
          settlementNo: 'TTS-OK',
          teamKey: 'm1::团队B',
          teamNameSnapshot: '团队B',
          carryInCents: 60,
        }),
      ],
      sources: [source()],
      linkedTargetIds: [],
      periodAt: TARGET_PERIOD,
    })
    expect(anomalies.map((item) => item.settlementId)).toEqual(['tts_target'])
  })

  it('读取层：按查询结果组装告警，且不产生任何写库语句', async () => {
    dbMocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("s.carryoverStatus = 'pending'")) {
        return [
          {
            teamKey: 'm1::金卢比22',
            settlementId: 'tts_src',
            settlementNo: 'TTS2026112310232601J8WF',
            sourceBatchNo: 'ST20261123000001',
            periodAt: '2026-11-23 07:20:47',
            amountCents: 60,
            status: 'confirmed',
          },
        ]
      }
      if (sql.includes('FROM team_tail_settlement_carryover_links')) return []
      if (sql.startsWith('SELECT * FROM team_tail_settlements')) {
        return [
          {
            id: 'tts_target',
            settlementNo: 'TTS2026112310290801D0PL',
            sourceBatchId: 'b2',
            managerId: 'm1',
            managerNameSnapshot: '经理A',
            teamKey: 'm1::金卢比22',
            teamNameSnapshot: '金卢比22',
            status: 'paid',
            carryInCents: 0,
            netAmountCents: 3840,
          },
        ]
      }
      return []
    })

    const batch = {
      id: 'b2',
      batchNo: 'ST20261123000002',
      status: 'completed',
      settleMode: 'manager_only',
      managerId: 'm1',
      managerNameSnapshot: '经理A',
      completedAt: TARGET_PERIOD,
      fundingConfirmedAt: TARGET_PERIOD,
      createdAt: '2026-11-23 10:27:56',
    } as SettlementBatchRow

    const result = await readTeamTailCarryoverHealth(batch)
    expect(result.checkedCount).toBe(1)
    expect(result.anomalyCount).toBe(1)
    expect(result.anomalies[0].sources[0].amountCents).toBe(60)

    const writeCalls = dbMocks.query.mock.calls.filter(([sql]) =>
      /^\s*(INSERT|UPDATE|DELETE)/i.test(String(sql))
    )
    expect(writeCalls).toEqual([])
  })
})
