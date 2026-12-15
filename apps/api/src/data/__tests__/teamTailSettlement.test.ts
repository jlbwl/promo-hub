import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  buildTeamTailSettlementDrafts,
  TEAM_TAIL_CALC_VERSION,
} from '../teamTailSettlement.js'
import type { TeamTailPreviewResult } from '../teamTailPreview.js'

function preview(): TeamTailPreviewResult {
  return {
    batch: {
      id: 'b1',
      batchNo: 'JS20261120001',
      status: 'completed',
      settleMode: 'manager_only',
      managerId: 'm1',
      managerNameSnapshot: '经理A',
      completedAt: '2026-11-20 10:00:00',
      fundingConfirmedAt: '2026-11-20 09:00:00',
    },
    teams: [
      {
        teamKey: 'm1::团队A',
        managerId: 'm1',
        teamName: '团队A',
        orderCount: 3,
        qualifiedCount: 1,
        qualifiedTailCents: 800,
        prepayRolledIntoTailCents: 0,
        paidTailDeductionCents: 200,
        rejectedCount: 1,
        rejectedPaidPrepayCents: 300,
        rejectedPaidTailCents: 0,
        refundedCents: 100,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        rejectedDeductionCents: 200,
        pendingCount: 1,
        pendingTailCents: 500,
        exceptionCount: 0,
        netAmountCents: 600,
        settlementDirection: 'payable',
        carryoverCents: 0,
      },
      {
        teamKey: 'm1::团队B',
        managerId: 'm1',
        teamName: '团队B',
        orderCount: 1,
        qualifiedCount: 0,
        qualifiedTailCents: 0,
        prepayRolledIntoTailCents: 0,
        paidTailDeductionCents: 0,
        rejectedCount: 1,
        rejectedPaidPrepayCents: 400,
        rejectedPaidTailCents: 0,
        refundedCents: 0,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        rejectedDeductionCents: 400,
        pendingCount: 0,
        pendingTailCents: 0,
        exceptionCount: 0,
        netAmountCents: -400,
        settlementDirection: 'carryover',
        carryoverCents: 400,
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
        completedAt: '2026-11-20 12:00:00',
        kind: 'qualified',
        snapshotTailCents: 1000,
        snapshotPrepayCents: 0,
        prepayRolledIntoTailCents: 0,
        prepayStatus: 'none',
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
        snapshotPrepayCents: 0,
        prepayRolledIntoTailCents: 0,
        prepayStatus: 'paid',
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
      {
        orderId: 'p1',
        teamKey: 'm1::团队A',
        managerId: 'm1',
        teamName: '团队A',
        productName: '产品3',
        orderStatus: 'pending_payment',
        completedAt: null,
        kind: 'pending',
        snapshotTailCents: 500,
        snapshotPrepayCents: 0,
        prepayRolledIntoTailCents: 0,
        prepayStatus: 'none',
        paidTailDeductionCents: 0,
        qualifiedTailCents: 0,
        paidPrepayCents: 0,
        rejectedPaidTailCents: 0,
        refundedCents: 0,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        deductionCents: 0,
        netCents: 0,
        pendingTailCents: 500,
        exceptionLabels: [],
      },
      {
        orderId: 'x1',
        teamKey: 'm1::团队B',
        managerId: 'm1',
        teamName: '团队B',
        productName: '产品4',
        orderStatus: 'rejected',
        completedAt: null,
        kind: 'rejected',
        snapshotTailCents: 0,
        snapshotPrepayCents: 0,
        prepayRolledIntoTailCents: 0,
        prepayStatus: 'paid',
        paidTailDeductionCents: 0,
        qualifiedTailCents: 0,
        paidPrepayCents: 400,
        rejectedPaidTailCents: 0,
        refundedCents: 0,
        reversalCents: 0,
        offsetRecoveredCents: 0,
        deductionCents: 400,
        netCents: -400,
        pendingTailCents: 0,
        exceptionLabels: ['批次成员已释放'],
      },
    ],
    totals: {
      teamCount: 2,
      orderCount: 4,
      qualifiedCount: 1,
      qualifiedTailCents: 800,
      prepayRolledIntoTailCents: 0,
      paidTailDeductionCents: 200,
      rejectedCount: 2,
      rejectedPaidPrepayCents: 700,
      rejectedPaidTailCents: 0,
      refundedCents: 100,
      offsetRecoveredCents: 0,
      rejectedDeductionCents: 600,
      pendingCount: 1,
      pendingTailCents: 500,
      exceptionCount: 0,
      netAmountCents: 200,
    },
    generatedAt: '2026-11-21 10:00:00',
  }
}

describe('团队尾款 draft 快照', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('按团队生成单头与明细，保留预览金额与计算口径版本', () => {
    const drafts = buildTeamTailSettlementDrafts(
      preview(),
      { id: 'admin1', name: '管理员A' },
      new Date('2026-11-21T10:00:00')
    )

    expect(drafts).toHaveLength(2)
    const [teamA, teamB] = drafts
    expect(teamA.header.teamNameSnapshot).toBe('团队A')
    expect(teamA.header.status).toBe('draft')
    expect(teamA.header.calcVersion).toBe(TEAM_TAIL_CALC_VERSION)
    expect(teamA.header.calculatedBy).toBe('管理员A')
    expect(teamA.header.netAmountCents).toBe(600)
    expect(teamA.header.rejectedDeductionCents).toBe(200)
    expect(teamA.header.pendingTailCents).toBe(500)
    expect(teamA.header.settlementDirection).toBe('payable')
    expect(teamA.items).toHaveLength(3)
    expect(teamA.items.map((item) => item.orderId)).toEqual(['o1', 'r1', 'p1'])

    expect(teamB.header.settlementDirection).toBe('carryover')
    expect(teamB.header.carryoverCents).toBe(400)
    expect(teamB.items).toHaveLength(1)
    expect(teamB.items[0].exceptionLabels).toBe(JSON.stringify(['批次成员已释放']))
  })

  it('快照单号带 TTS 前缀且互不重复', () => {
    const drafts = buildTeamTailSettlementDrafts(preview(), { id: 'admin1', name: '管理员A' })
    const numbers = drafts.map((draft) => draft.header.settlementNo)
    expect(numbers.every((no) => no.startsWith('TTS'))).toBe(true)
    expect(new Set(numbers).size).toBe(numbers.length)
  })

  it('预付未打款并入尾款：单头与明细固化 0 预付留痕字段', () => {
    const data = preview()
    data.teams[0] = {
      ...data.teams[0],
      qualifiedTailCents: 1360,
      prepayRolledIntoTailCents: 360,
      netAmountCents: 1160,
    }
    data.orders[0] = {
      ...data.orders[0],
      snapshotPrepayCents: 360,
      prepayRolledIntoTailCents: 360,
      prepayStatus: 'pending',
      qualifiedTailCents: 1360,
      netCents: 1160,
    }
    data.totals = {
      ...data.totals,
      qualifiedTailCents: 1360,
      prepayRolledIntoTailCents: 360,
      netAmountCents: 760,
    }

    const drafts = buildTeamTailSettlementDrafts(data, { id: 'admin1', name: '管理员A' })
    const teamA = drafts[0]
    expect(teamA.header.prepayRolledIntoTailCents).toBe(360)
    const item = teamA.items.find((row) => row.orderId === 'o1')!
    expect(item.snapshotPrepayCents).toBe(360)
    expect(item.prepayRolledIntoTailCents).toBe(360)
    expect(item.prepayStatus).toBe('pending')
    // 金额守恒：快照尾款 + 并入预付 = 应结尾款
    expect(item.snapshotTailCents + item.prepayRolledIntoTailCents).toBe(item.qualifiedTailCents)
  })

  it('明细完成时间按 MySQL 墙钟写入，ISO 输入不会原样落库', () => {
    const data = preview()
    data.orders[0] = { ...data.orders[0], completedAt: '2026-11-20T04:00:00.000Z' }
    const drafts = buildTeamTailSettlementDrafts(data, { id: 'admin1', name: '管理员A' })
    const items = drafts[0].items
    expect(items.find((item) => item.orderId === 'o1')?.completedAtSnapshot).toBe(
      '2026-11-20 12:00:00'
    )
    expect(items.find((item) => item.orderId === 'p1')?.completedAtSnapshot).toBeNull()
  })
})
