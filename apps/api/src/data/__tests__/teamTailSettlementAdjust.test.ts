import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import { adjustTeamTailSettlement } from '../teamTailSettlement.js'

type Row = Record<string, unknown>

interface FakeState {
  header: Row
  adjustments: Row[]
}

let current: FakeState

function baseHeader(overrides: Row = {}): Row {
  return {
    id: 'tts1',
    settlementNo: 'TTS20261123001',
    sourceBatchId: 'b1',
    teamKey: 'm1::团队A',
    managerId: 'm1',
    teamNameSnapshot: '团队A',
    status: 'draft',
    orderCount: 1,
    qualifiedCount: 1,
    qualifiedTailCents: 800,
    paidTailDeductionCents: 0,
    rejectedCount: 0,
    rejectedPaidPrepayCents: 0,
    rejectedPaidTailCents: 0,
    refundedCents: 0,
    reversalCents: 0,
    offsetRecoveredCents: 0,
    rejectedDeductionCents: 0,
    pendingCount: 0,
    pendingTailCents: 0,
    exceptionCount: 0,
    netAmountCents: 800,
    settlementDirection: 'payable',
    carryoverCents: 0,
    adjustmentCents: 0,
    recalcCount: 0,
    calcVersion: 'v1',
    calculatedBy: '管理员A',
    calculatedAt: '2026-11-23 09:00:00',
    lastRecalculatedBy: '',
    lastRecalculatedAt: null,
    confirmedBy: '',
    confirmedAt: null,
    paidBy: '',
    paidAt: null,
    paidAmountCents: 0,
    voucherId: '',
    voucherNo: '',
    payRemark: '',
    carryoverMemo: '',
    carryoverStatus: '',
    remark: '',
    createdAt: '2026-11-23 09:00:00',
    updatedAt: '2026-11-23 09:00:00',
    ...overrides,
  }
}

function install(state: FakeState): void {
  current = state
  const conn = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      const text = String(sql).replace(/\s+/g, ' ').trim()
      if (text.startsWith('SELECT * FROM team_tail_settlements WHERE id = ?')) {
        return [state.header?.id === params[0] ? [state.header] : []]
      }
      if (text.startsWith('UPDATE team_tail_settlements')) {
        state.header.netAmountCents = Number(params[0])
        state.header.netAmount = Number(params[1])
        state.header.adjustmentCents =
          Number(state.header.adjustmentCents || 0) + Number(params[2] || 0)
        state.header.settlementDirection = String(params[3] || 'payable')
        state.header.carryoverCents = Number(params[4] || 0)
        state.header.status = 'draft'
        state.header.confirmedBy = ''
        state.header.confirmedAt = null
        state.header.carryoverMemo = ''
        state.header.carryoverStatus = ''
        return [{ affectedRows: 1 }]
      }
      if (text.startsWith('INSERT INTO team_tail_settlement_adjustments')) {
        state.adjustments.push({
          id: params[0],
          teamSettlementId: params[1],
          beforeNetAmountCents: params[2],
          afterNetAmountCents: params[3],
          adjustAmountCents: params[4],
          reason: params[5],
          operatorId: params[6],
          operatorName: params[7],
        })
        return [{ affectedRows: 1 }]
      }
      throw new Error(`Unhandled SQL in fake conn: ${text}`)
    }),
  }
  dbMocks.withTransaction.mockImplementation(async (fn: (c: unknown) => unknown) => fn(conn))
}

const ADMIN = { id: 'admin1', name: '管理员A', role: 'admin' }

beforeEach(() => {
  vi.clearAllMocks()
  current = { header: baseHeader(), adjustments: [] }
})

describe('团队尾款调整单', () => {
  it('draft 调整为正数：写调整日志、累计 adjustmentCents、保持 draft', async () => {
    const state = { header: baseHeader(), adjustments: [] as Row[] }
    install(state)

    const result = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: 650,
      reason: '线下协商，抵扣 150 元',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.netAmountCents).toBe(650)
    expect(result.settlement.adjustmentCents).toBe(-150)
    expect(result.settlement.status).toBe('draft')
    expect(result.adjustment.beforeNetAmountCents).toBe(800)
    expect(result.adjustment.afterNetAmountCents).toBe(650)
    expect(result.adjustment.adjustAmountCents).toBe(-150)
    expect(result.adjustment.reason).toBe('线下协商，抵扣 150 元')
    expect(result.adjustment.operatorName).toBe('管理员A')
    expect(state.adjustments).toHaveLength(1)
  })

  it('confirmed 调整后回到 draft 并清空确认与挂账字段', async () => {
    const state = {
      header: baseHeader({
        status: 'confirmed',
        confirmedBy: '管理员A',
        confirmedAt: '2026-11-23 10:00:00',
        carryoverStatus: 'pending',
        carryoverMemo: '结转下期',
      }),
      adjustments: [] as Row[],
    }
    install(state)

    const result = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: 900,
      reason: '补充线下折让',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.status).toBe('draft')
    expect(result.settlement.confirmedBy).toBe('')
    expect(result.settlement.confirmedAt).toBeNull()
    expect(result.settlement.carryoverStatus).toBe('')
    expect(result.settlement.carryoverMemo).toBe('')
    expect(result.settlement.adjustmentCents).toBe(100)
  })

  it('调整为负净额时自动转为挂账方向', async () => {
    const state = { header: baseHeader(), adjustments: [] as Row[] }
    install(state)

    const result = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: -200,
      reason: '差额挂账下期抵扣',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.netAmountCents).toBe(-200)
    expect(result.settlement.settlementDirection).toBe('carryover')
    expect(result.settlement.carryoverCents).toBe(200)
    expect(result.settlement.adjustmentCents).toBe(-1000)
  })

  it('已打款/已结案拒绝调整', async () => {
    for (const status of ['paid', 'no_payment']) {
      const state = { header: baseHeader({ status }), adjustments: [] as Row[] }
      install(state)
      const result = await adjustTeamTailSettlement({
        id: 'tts1',
        netAmountCents: 100,
        reason: '尝试调整',
        operator: ADMIN,
      })
      expect(result).toEqual({ ok: false, reason: 'NOT_ADJUSTABLE' })
      expect(state.adjustments).toHaveLength(0)
      expect(state.header.netAmountCents).toBe(800)
    }
  })

  it('净额未变化返回 NO_CHANGE，原因必填返回 REASON_REQUIRED', async () => {
    const state = { header: baseHeader(), adjustments: [] as Row[] }
    install(state)

    const noChange = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: 800,
      reason: '无变化',
      operator: ADMIN,
    })
    expect(noChange).toEqual({ ok: false, reason: 'NO_CHANGE' })

    const noReason = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: 700,
      reason: '   ',
      operator: ADMIN,
    })
    expect(noReason).toEqual({ ok: false, reason: 'REASON_REQUIRED' })
    expect(state.adjustments).toHaveLength(0)
  })

  it('结算单不存在返回 NOT_FOUND', async () => {
    const state = { header: baseHeader({ id: 'other' }), adjustments: [] as Row[] }
    install(state)
    const result = await adjustTeamTailSettlement({
      id: 'tts1',
      netAmountCents: 100,
      reason: 'x',
      operator: ADMIN,
    })
    expect(result).toEqual({ ok: false, reason: 'NOT_FOUND' })
  })
})
