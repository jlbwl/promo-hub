import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  confirmTeamTailSettlement,
  payTeamTailSettlement,
  reopenTeamTailSettlement,
  TEAM_TAIL_DEFAULT_CARRYOVER_MEMO,
} from '../teamTailSettlement.js'

type Row = Record<string, unknown>

interface FakeState {
  header: Row
  items: Row[]
  tails: Row[]
  prepays: Row[]
  operations: Row[]
  orders: Row[]
  snapshots: string[]
  refundTasks: Row[]
  deductionLogs: Row[]
  recalcLogs: Row[]
  vouchers: string[]
  otherTeamItems: Row[]
  /** legacy_team_payout 历史批次 ID：这些批次内的订单不由团队尾款回写 settled */
  legacyBatchIds: string[]
  /** 源批次（尾款双重前置 A+B 判定用）：默认已复核 + 已交款确认 */
  batches: Row[]
  commissionRows: Row[]
  conn: { query: ReturnType<typeof vi.fn> }
}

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
    prepayRolledIntoTailCents: 0,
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

function baseItem(overrides: Row = {}): Row {
  return {
    id: 'ttsi1',
    teamSettlementId: 'tts1',
    orderId: 'o1',
    teamKey: 'm1::团队A',
    managerId: 'm1',
    teamNameSnapshot: '团队A',
    productNameSnapshot: '产品1',
    orderStatusSnapshot: 'approved',
    completedAtSnapshot: '2026-11-22 12:00:00',
    kind: 'qualified',
    snapshotTailCents: 800,
    snapshotPrepayCents: 0,
    prepayRolledIntoTailCents: 0,
    prepayStatus: 'none',
    paidTailDeductionCents: 0,
    qualifiedTailCents: 800,
    paidPrepayCents: 0,
    rejectedPaidTailCents: 0,
    refundedCents: 0,
    reversalCents: 0,
    offsetRecoveredCents: 0,
    deductionCents: 0,
    netCents: 800,
    pendingTailCents: 0,
    exceptionLabels: '[]',
    commissionSettlementId: '',
    prepayRefundTaskId: '',
    createdAt: '2026-11-23 09:00:00',
    ...overrides,
  }
}

function baseOrder(overrides: Row = {}): Row {
  return {
    id: 'o1',
    userName: '用户A',
    userPhone: '13800000000',
    fundAccount: '支付宝-13800000000',
    productName: '产品1',
    optionLabel: '',
    completedAt: '2026-11-22 12:00:00',
    status: 'approved',
    deleted: 0,
    payoutBatchId: 'b1',
    ...overrides,
  }
}

function makeState(overrides: Partial<FakeState> = {}): FakeState {
  const state: FakeState = {
    header: baseHeader(),
    items: [baseItem()],
    tails: [],
    prepays: [],
    operations: [],
    orders: [baseOrder()],
    snapshots: ['o1'],
    refundTasks: [],
    deductionLogs: [],
    recalcLogs: [],
    vouchers: ['v1'],
    otherTeamItems: [],
    legacyBatchIds: [],
    batches: [
      {
        id: 'b1',
        batchNo: 'B20261123001',
        status: 'completed',
        fundingConfirmedAt: '2026-11-23 09:30:00',
        fundingConfirmedBy: 'admin1',
      },
    ],
    commissionRows: [{ orderId: 'o1', status: 'pending', paidAt: null }],
    conn: { query: vi.fn() },
    ...overrides,
  }

  state.conn.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim()

    if (text.startsWith('SELECT * FROM team_tail_settlements WHERE id = ?')) {
      return [state.header?.id === params[0] ? [state.header] : []]
    }
    if (text.startsWith('SELECT id, batchNo, status, fundingConfirmedAt, fundingConfirmedBy FROM settlement_batches')) {
      const batch = state.batches.find((row) => row.id === String(params[0]))
      return [batch ? [batch] : []]
    }
    if (text.startsWith('UPDATE team_tail_settlements')) {
      if (text.includes("SET status = 'draft'")) {
        state.header.status = 'draft'
        state.header.confirmedBy = ''
        state.header.confirmedAt = null
        state.header.carryoverMemo = ''
        state.header.carryoverStatus = ''
      } else if (text.includes('SET status = ?')) {
        state.header.status = String(params[0])
        state.header.confirmedBy = String(params[1] || '')
        state.header.confirmedAt = '2026-11-23 10:00:00'
        state.header.carryoverMemo = String(params[2] || '')
        state.header.carryoverStatus = String(params[3] || '')
        state.header.remark = String(params[4] || '')
      } else if (text.includes("SET status = 'paid'")) {
        state.header.status = 'paid'
        state.header.paidBy = String(params[0] || '')
        state.header.paidAt = '2026-11-23 11:00:00'
        state.header.paidAmountCents = Number(params[1]) || 0
        state.header.voucherId = String(params[2] || '')
        state.header.voucherNo = String(params[3] || '')
        state.header.payRemark = String(params[4] || '')
      }
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('INSERT INTO team_tail_settlement_recalc_logs')) {
      state.recalcLogs.push({
        id: params[0],
        teamSettlementId: params[1],
        beforeNetAmountCents: params[2],
        afterNetAmountCents: params[3],
        reason: params[4],
        operatorId: params[5],
        operatorName: params[6],
      })
      return [{ affectedRows: 1 }]
    }
    if (text.includes('FROM team_tail_settlement_items i JOIN team_tail_settlements h')) {
      // 模拟 SQL 的「只对会产生付款的明细判冲突」谓词
      const payableOnly = text.includes("i.kind = 'qualified' OR i.netCents > 0")
      return [
        state.otherTeamItems.filter(
          (row) => !payableOnly || row.kind === 'qualified' || Number(row.netCents) > 0
        ),
      ]
    }
    if (text.startsWith('SELECT * FROM team_tail_settlement_items')) {
      return [state.items]
    }
    if (text.startsWith('UPDATE team_tail_settlement_items')) {
      const item = state.items.find((row) => row.id === params[1])
      if (item) {
        if (text.includes('commissionSettlementId')) item.commissionSettlementId = params[0]
        if (text.includes('prepayRefundTaskId')) item.prepayRefundTaskId = params[0]
      }
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('SELECT id, userName')) {
      const ids = new Set(params)
      return [state.orders.filter((row) => ids.has(row.id))]
    }
    if (text.startsWith('SELECT id FROM settlement_vouchers')) {
      return [state.vouchers.includes(String(params[0])) ? [{ id: params[0] }] : []]
    }
    if (text.startsWith('SELECT id, orderId, amountCents FROM commission_settlements')) {
      const list = text.includes("'prepay'") ? state.prepays : state.tails
      const row = list.find((item) => item.orderId === params[0])
      return [row ? [row] : []]
    }
    if (text.startsWith('SELECT action FROM commission_settlement_operations')) {
      return [
        state.operations
          .filter((row) => row.settlementId === params[0])
          .map((row) => ({ action: row.action })),
      ]
    }
    if (text.startsWith('SELECT id FROM commission_snapshots')) {
      return [state.snapshots.includes(String(params[0])) ? [{ id: `snap_${params[0]}` }] : []]
    }
    if (text.startsWith('INSERT INTO commission_settlements')) {
      const isPrepay = text.includes("'prepay'")
      const row = {
        id: params[0],
        orderId: params[1],
        amountCents: params[3],
        settleStage: isPrepay ? 'prepay' : 'tail',
        createdAt: '2026-11-23 11:00:00',
      }
      if (isPrepay) state.prepays.push(row)
      else state.tails.push(row)
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('INSERT INTO commission_settlement_operations')) {
      state.operations.push({
        id: params[0],
        settlementId: params[1],
        orderId: params[2],
        action: params[3],
        amountCents: params[4],
        createdAt: '2026-11-23 11:00:00',
      })
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('SELECT createdAt FROM commission_settlement_operations')) {
      return [[{ createdAt: '2026-11-23 11:00:00' }]]
    }
    if (text.startsWith('SELECT paidAt FROM commission_settlements')) {
      return [[{ paidAt: '2026-11-23 11:00:00' }]]
    }
    if (text.startsWith('SELECT id, settleStage FROM commission_settlements')) {
      return [
        [
          ...state.tails
            .filter((row) => row.orderId === params[0])
            .map((row) => ({ id: row.id, settleStage: 'tail' })),
          ...state.prepays
            .filter((row) => row.orderId === params[0])
            .map((row) => ({ id: row.id, settleStage: 'prepay' })),
        ],
      ]
    }
    if (text.startsWith('SELECT settlementId, action FROM commission_settlement_operations')) {
      return [state.operations.map((row) => ({ settlementId: row.settlementId, action: row.action }))]
    }
    if (text.startsWith('UPDATE orders SET status')) {
      // 按真实 SQL 的 WHERE 语义模拟：旧守卫跳过已入批订单，新守卫只排除 legacy_team_payout 批次
      const order = state.orders.find((row) => row.id === String(params[0]))
      if (!order) return [{ affectedRows: 0 }]
      const statusBlocked =
        ['settled', 'rejected', 'merged'].includes(String(order.status)) ||
        Number(order.deleted) !== 0
      const blockedByBatch = text.includes('payoutBatchId IS NULL')
        ? Boolean(order.payoutBatchId)
        : text.includes('legacy_team_payout')
          ? state.legacyBatchIds.includes(String(order.payoutBatchId || ''))
          : false
      if (statusBlocked || blockedByBatch) return [{ affectedRows: 0 }]
      order.status = 'settled'
      order.settledAt = '2026-11-23 11:00:00'
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('SELECT status FROM orders')) {
      const order = state.orders.find((row) => row.id === String(params[0]))
      return [order ? [{ status: order.status }] : []]
    }
    if (text.startsWith('UPDATE commissions')) {
      // syncOrderSettledTx：SET status='paid', paidAt=COALESCE(paidAt, NOW()) WHERE orderId = ?
      const touched = state.commissionRows.filter((row) => row.orderId === String(params[0]))
      touched.forEach((row) => {
        row.status = 'paid'
        row.paidAt = '2026-11-23 11:00:00'
      })
      return [{ affectedRows: touched.length }]
    }
    if (text.startsWith('SELECT * FROM prepay_refund_tasks')) {
      const task = state.refundTasks.find((row) => row.orderId === params[0])
      return [task ? [task] : []]
    }
    if (text.startsWith('UPDATE prepay_refund_tasks')) {
      const task = state.refundTasks.find((row) => row.id === params[3])
      if (task) {
        task.status = 'offset'
        task.handledBy = params[0]
        task.handledAt = '2026-11-23 11:00:00'
        task.teamSettlementId = params[1]
        task.handledRemark = params[2]
      }
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('INSERT INTO team_tail_settlement_deduction_logs')) {
      state.deductionLogs.push({
        id: params[0],
        teamSettlementId: params[1],
        orderId: params[2],
        deductionCents: params[3],
        prepayRefundTaskId: params[4],
        taskStatus: params[5],
        remark: params[6],
        operatorId: params[7],
        operatorName: params[8],
      })
      return [{ affectedRows: 1 }]
    }
    if (text.startsWith('UPDATE commission_settlements')) {
      return [{ affectedRows: 1 }]
    }
    throw new Error(`Unhandled SQL in fake conn: ${text}`)
  })

  return state
}

function install(state: FakeState): void {
  dbMocks.withTransaction.mockImplementation(async (fn: (conn: unknown) => unknown) =>
    fn(state.conn)
  )
}

const ADMIN = { id: 'admin1', name: '管理员A', role: 'admin' }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('团队尾款确认', () => {
  it('负净额确认：记录确认人/时间、写挂账并结案退款任务', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'draft',
        netAmountCents: -400,
        settlementDirection: 'carryover',
        carryoverCents: 400,
        qualifiedCount: 0,
        qualifiedTailCents: 0,
        rejectedCount: 1,
        rejectedDeductionCents: 400,
        orderCount: 1,
      }),
      items: [
        baseItem({
          kind: 'rejected',
          snapshotTailCents: 0,
          qualifiedTailCents: 0,
          paidPrepayCents: 400,
          deductionCents: 400,
          netCents: -400,
        }),
      ],
      orders: [baseOrder({ id: 'o1', status: 'rejected' })],
      refundTasks: [
        { id: 'task1', orderId: 'o1', status: 'pending', teamSettlementId: '', handledRemark: '' },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '确认挂账',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.status).toBe('confirmed')
    expect(result.closedAsNoPayment).toBe(false)
    expect(result.settlement.confirmedBy).toBe('管理员A')
    expect(result.settlement.carryoverStatus).toBe('pending')
    expect(result.settlement.carryoverMemo).toBe(TEAM_TAIL_DEFAULT_CARRYOVER_MEMO)
    expect(result.closedDeductionCount).toBe(1)
    expect(state.refundTasks[0].status).toBe('offset')
    expect(state.refundTasks[0].handledRemark).toContain('随团队尾款结算抵扣')
    expect(state.deductionLogs).toHaveLength(1)
    expect(state.deductionLogs[0].taskStatus).toBe('offset')
  })

  it('可支付单也在确认时统一结案退款任务', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'draft',
        netAmountCents: 600,
        qualifiedTailCents: 800,
        rejectedCount: 1,
        rejectedDeductionCents: 200,
        orderCount: 2,
      }),
      items: [
        baseItem(),
        baseItem({
          id: 'ttsi2',
          orderId: 'r1',
          kind: 'rejected',
          snapshotTailCents: 0,
          qualifiedTailCents: 0,
          paidPrepayCents: 300,
          refundedCents: 100,
          deductionCents: 200,
          netCents: -200,
        }),
      ],
      orders: [baseOrder(), baseOrder({ id: 'r1', status: 'rejected' })],
      refundTasks: [
        { id: 'task1', orderId: 'r1', status: 'pending', teamSettlementId: '', handledRemark: '' },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.status).toBe('confirmed')
    expect(result.closedAsNoPayment).toBe(false)
    expect(result.closedDeductionCount).toBe(1)
    expect(state.refundTasks[0].status).toBe('offset')
    expect(state.refundTasks[0].teamSettlementId).toBe('tts1')
    expect(state.deductionLogs).toHaveLength(1)
    expect(state.deductionLogs[0].taskStatus).toBe('offset')
  })

  it('净额为 0 时确认直接结案为 no_payment，不进入打款', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'draft',
        netAmountCents: 0,
        qualifiedTailCents: 400,
        rejectedCount: 1,
        rejectedDeductionCents: 400,
        orderCount: 2,
      }),
      items: [
        baseItem({ qualifiedTailCents: 400, snapshotTailCents: 400, netCents: 400 }),
        baseItem({
          id: 'ttsi2',
          orderId: 'r1',
          kind: 'rejected',
          snapshotTailCents: 0,
          qualifiedTailCents: 0,
          paidPrepayCents: 400,
          deductionCents: 400,
          netCents: -400,
        }),
      ],
      orders: [baseOrder({ completedAt: '2026-11-22 12:00:00' }), baseOrder({ id: 'r1', status: 'rejected' })],
      refundTasks: [
        { id: 'task1', orderId: 'r1', status: 'pending', teamSettlementId: '', handledRemark: '' },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.closedAsNoPayment).toBe(true)
    expect(result.settlement.status).toBe('no_payment')
    expect(result.settlement.carryoverStatus).toBe('')
    expect(result.closedDeductionCount).toBe(1)
    expect(state.refundTasks[0].status).toBe('offset')
    expect(state.tails).toHaveLength(0)
    expect(state.operations).toHaveLength(0)
  })

  it('重复确认幂等返回，不重复写扣减日志', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        netAmountCents: -400,
        settlementDirection: 'carryover',
        carryoverCents: 400,
        confirmedBy: '管理员A',
        confirmedAt: '2026-11-23 10:00:00',
        carryoverStatus: 'pending',
        carryoverMemo: TEAM_TAIL_DEFAULT_CARRYOVER_MEMO,
      }),
      items: [
        baseItem({
          kind: 'rejected',
          snapshotTailCents: 0,
          qualifiedTailCents: 0,
          deductionCents: 400,
        }),
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.idempotent).toBe(true)
    expect(result.closedDeductionCount).toBe(0)
    expect(result.closedAsNoPayment).toBe(false)
    expect(state.deductionLogs).toHaveLength(0)
  })

  it('同一订单已在其他已确认结算单时拒绝确认', async () => {
    const state = makeState({
      otherTeamItems: [
        {
          orderId: 'o1',
          teamSettlementId: 'tts2',
          settlementNo: 'TTS20261123002',
          status: 'confirmed',
          kind: 'qualified',
          netCents: 800,
        },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result).toEqual({
      ok: false,
      reason: 'ORDER_CONFLICT',
      conflicts: [
        {
          orderId: 'o1',
          teamSettlementId: 'tts2',
          settlementNo: 'TTS20261123002',
          status: 'confirmed',
        },
      ],
    })
    expect(state.header.status).toBe('draft')
  })

  it('历史单中的驳回 0 元明细不阻塞新的补充结算单确认', async () => {
    const state = makeState({
      otherTeamItems: [
        {
          orderId: 'o1',
          teamSettlementId: 'tts2',
          settlementNo: 'TTS20261123002',
          status: 'paid',
          kind: 'rejected',
          netCents: 0,
        },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '复审合格补充结算',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.status).toBe('confirmed')
    expect(state.header.status).toBe('confirmed')
  })

  it('已付款的合格明细仍阻塞，即使净额被已付尾款扣减为 0', async () => {
    const state = makeState({
      otherTeamItems: [
        {
          orderId: 'o1',
          teamSettlementId: 'tts2',
          settlementNo: 'TTS20261123002',
          status: 'paid',
          kind: 'qualified',
          netCents: 0,
        },
      ],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result).toEqual({
      ok: false,
      reason: 'ORDER_CONFLICT',
      conflicts: [
        {
          orderId: 'o1',
          teamSettlementId: 'tts2',
          settlementNo: 'TTS20261123002',
          status: 'paid',
        },
      ],
    })
    expect(state.header.status).toBe('draft')
  })
})

describe('团队尾款退回 draft', () => {
  it('已确认结算单退回 draft，记录操作人与原因', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        confirmedBy: '管理员A',
        confirmedAt: '2026-11-23 10:00:00',
      }),
    })
    install(state)

    const result = await reopenTeamTailSettlement({
      id: 'tts1',
      reason: '订单完成事实变化',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.settlement.status).toBe('draft')
    expect(state.header.status).toBe('draft')
    expect(state.header.confirmedBy).toBe('')
    expect(state.recalcLogs).toHaveLength(1)
    expect(state.recalcLogs[0].reason).toBe('退回 draft：订单完成事实变化')
    expect(state.recalcLogs[0].operatorName).toBe('管理员A')
  })

  it('无需打款的结算单也可退回 draft', async () => {
    const state = makeState({
      header: baseHeader({ status: 'no_payment', netAmountCents: 0 }),
    })
    install(state)

    const result = await reopenTeamTailSettlement({
      id: 'tts1',
      reason: '需要补记一笔驳回扣减',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    expect(state.header.status).toBe('draft')
    expect(state.recalcLogs).toHaveLength(1)
  })

  it('已打款结算单不可退回', async () => {
    const state = makeState({ header: baseHeader({ status: 'paid' }) })
    install(state)

    const result = await reopenTeamTailSettlement({
      id: 'tts1',
      reason: '尝试退回',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'NOT_REOPENABLE' })
    expect(state.header.status).toBe('paid')
  })

  it('退回原因为空时拒绝', async () => {
    const state = makeState({ header: baseHeader({ status: 'confirmed' }) })
    install(state)

    const result = await reopenTeamTailSettlement({
      id: 'tts1',
      reason: '   ',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'REASON_REQUIRED' })
    expect(state.header.status).toBe('confirmed')
  })
})

describe('团队尾款打款', () => {
  const VOUCHER = { voucherId: 'v1', voucherNo: 'SN20261123001' }

  it('draft 不能打款', async () => {
    const state = makeState({ header: baseHeader({ status: 'draft' }) })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 800,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'NOT_CONFIRMED' })
  })

  it('无需打款的结算单不能打款', async () => {
    const state = makeState({ header: baseHeader({ status: 'no_payment', netAmountCents: 0 }) })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 0,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'NO_PAYMENT_REQUIRED' })
  })

  it('挂账单禁止打款', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        netAmountCents: -400,
        settlementDirection: 'carryover',
        carryoverCents: 400,
      }),
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: -400,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'CARRYOVER_NOT_PAYABLE' })
  })

  it('缺少附件或流水号时拒绝打款', async () => {
    const state = makeState({ header: baseHeader({ status: 'confirmed' }) })
    install(state)

    const missingVoucher = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 800,
      voucherId: '',
      voucherNo: 'SN20261123001',
      remark: '',
      operator: ADMIN,
    })
    expect(missingVoucher).toEqual({ ok: false, reason: 'VOUCHER_REQUIRED' })

    const missingNo = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 800,
      voucherId: 'v1',
      voucherNo: '',
      remark: '',
      operator: ADMIN,
    })
    expect(missingNo).toEqual({ ok: false, reason: 'VOUCHER_REQUIRED' })
    expect(state.header.status).toBe('confirmed')
  })

  it('打款金额必须等于快照净额', async () => {
    const state = makeState({ header: baseHeader({ status: 'confirmed', netAmountCents: 800 }) })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 700,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result).toEqual({
      ok: false,
      reason: 'AMOUNT_MISMATCH',
      expectedNetAmountCents: 800,
    })
    expect(state.header.status).toBe('confirmed')
  })

  it('重复打款幂等返回已打款，不二次入账', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'paid',
        paidBy: '管理员A',
        paidAt: '2026-11-23 11:00:00',
        paidAmountCents: 800,
      }),
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 800,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.alreadyPaid).toBe(true)
    expect(result.paidOrderCount).toBe(0)
    expect(state.tails).toHaveLength(0)
    expect(state.operations).toHaveLength(0)
  })

  it('打款回写尾款流水，驳回扣减不再在打款阶段重复结案', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        netAmountCents: 600,
        qualifiedTailCents: 800,
        rejectedCount: 1,
        rejectedDeductionCents: 200,
        orderCount: 2,
      }),
      items: [
        baseItem(),
        baseItem({
          id: 'ttsi2',
          orderId: 'r1',
          kind: 'rejected',
          snapshotTailCents: 0,
          qualifiedTailCents: 0,
          paidPrepayCents: 300,
          refundedCents: 100,
          deductionCents: 200,
          netCents: -200,
        }),
      ],
      orders: [baseOrder(), baseOrder({ id: 'r1', status: 'rejected' })],
      refundTasks: [
        { id: 'task1', orderId: 'r1', status: 'pending', teamSettlementId: '', handledRemark: '' },
      ],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 600,
      ...VOUCHER,
      remark: '批量打款',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.alreadyPaid).toBe(false)
    expect(result.paidOrderCount).toBe(1)
    expect(result.paidTailCents).toBe(800)
    expect(state.header.status).toBe('paid')
    expect(state.header.paidAmountCents).toBe(600)
    expect(state.tails).toHaveLength(1)
    expect(state.tails[0].amountCents).toBe(800)
    expect(state.operations).toHaveLength(1)
    expect(state.operations[0].action).toBe('mark_paid')
    expect(state.items[0].commissionSettlementId).toBe(state.tails[0].id)
    // 扣减已在确认时结案，打款阶段不再动退款任务
    expect(state.refundTasks[0].status).toBe('pending')
    expect(state.deductionLogs).toHaveLength(0)
  })

  it('预付未打款并入尾款：打款时一并结清预付流水，金额守恒', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        qualifiedTailCents: 600,
        netAmountCents: 600,
        prepayRolledIntoTailCents: 360,
      }),
      items: [
        baseItem({
          snapshotTailCents: 240,
          snapshotPrepayCents: 360,
          prepayRolledIntoTailCents: 360,
          prepayStatus: 'pending',
          qualifiedTailCents: 600,
          netCents: 600,
        }),
      ],
      tails: [{ id: 'cs_tail', orderId: 'o1', amountCents: 240, settleStage: 'tail' }],
      prepays: [{ id: 'cs_prepay', orderId: 'o1', amountCents: 360, settleStage: 'prepay' }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 600,
      ...VOUCHER,
      remark: '随尾款结清预付',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.paidOrderCount).toBe(1)
    expect(result.paidTailCents).toBe(600)
    // 预付 360 + 尾款 240 = 应结 600，两笔流水都进入已打款终态
    expect(
      state.operations
        .map((row) => `${row.settlementId}:${row.action}`)
        .sort()
    ).toEqual(['cs_prepay:mark_paid', 'cs_tail:mark_paid'].sort())
    expect(state.items[0].commissionSettlementId).toBe('cs_tail')
    expect(state.orders[0].status).toBe('settled')
  })

  it('逐单尾款已付但并入预付待付时只补付预付', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        qualifiedTailCents: 300,
        netAmountCents: 300,
        prepayRolledIntoTailCents: 300,
        paidTailDeductionCents: 700,
      }),
      items: [
        baseItem({
          snapshotTailCents: 1000,
          snapshotPrepayCents: 300,
          prepayRolledIntoTailCents: 300,
          prepayStatus: 'pending',
          paidTailDeductionCents: 700,
          qualifiedTailCents: 300,
          netCents: 300,
        }),
      ],
      tails: [{ id: 'cs_tail', orderId: 'o1', amountCents: 700, settleStage: 'tail' }],
      prepays: [{ id: 'cs_prepay', orderId: 'o1', amountCents: 300, settleStage: 'prepay' }],
      operations: [{ settlementId: 'cs_tail', orderId: 'o1', action: 'mark_paid' }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 300,
      ...VOUCHER,
      remark: '补付并入预付',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.paidOrderCount).toBe(1)
    expect(result.paidTailCents).toBe(300)
    expect(result.unsettledOrderCount).toBe(0)
    expect(state.header.status).toBe('paid')
    expect(state.header.paidAmountCents).toBe(300)
    expect(
      state.operations.map((row) => `${row.settlementId}:${row.action}`).sort()
    ).toEqual(['cs_prepay:mark_paid', 'cs_tail:mark_paid'].sort())
    expect(state.orders[0].status).toBe('settled')
  })

  it('逐单已打款且快照已扣减时只跳过不重付', async () => {
    const state = makeState({
      header: baseHeader({
        status: 'confirmed',
        netAmountCents: 300,
        orderCount: 2,
        qualifiedTailCents: 300,
        paidTailDeductionCents: 500,
      }),
      items: [
        baseItem({
          orderId: 'o1',
          snapshotTailCents: 500,
          paidTailDeductionCents: 500,
          qualifiedTailCents: 0,
          netCents: 0,
        }),
        baseItem({
          id: 'ttsi2',
          orderId: 'o2',
          snapshotTailCents: 300,
          qualifiedTailCents: 300,
          netCents: 300,
        }),
      ],
      orders: [baseOrder(), baseOrder({ id: 'o2' })],
      snapshots: ['o1', 'o2'],
      tails: [
        {
          id: 'tail1',
          orderId: 'o1',
          amountCents: 500,
          settleStage: 'tail',
          createdAt: '2026-11-22 12:00:00',
        },
      ],
      operations: [{ settlementId: 'tail1', orderId: 'o1', action: 'mark_paid' }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 300,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.paidOrderCount).toBe(1)
    expect(result.paidTailCents).toBe(300)
    expect(state.operations).toHaveLength(2)
    expect(state.header.status).toBe('paid')
  })

  it('逐单尾款已打款但快照未扣减时整单中止', async () => {
    const state = makeState({
      header: baseHeader({ status: 'confirmed', netAmountCents: 800 }),
      tails: [
        {
          id: 'tail1',
          orderId: 'o1',
          amountCents: 800,
          settleStage: 'tail',
          createdAt: '2026-11-22 12:00:00',
        },
      ],
      operations: [{ settlementId: 'tail1', orderId: 'o1', action: 'mark_paid' }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 800,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result).toEqual({ ok: false, reason: 'TAIL_ALREADY_PAID', orderId: 'o1' })
    expect(state.header.status).toBe('confirmed')
  })

  it('manager_only 批次订单打款后回写订单 settled 且佣金 paid', async () => {
    const state = makeState({
      header: baseHeader({ status: 'confirmed', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      orders: [baseOrder({ status: 'pending_payment', payoutBatchId: 'b1' })],
      commissionRows: [{ orderId: 'o1', status: 'pending', paidAt: null }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 1300,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 回归点：批次订单（payoutBatchId 非空）不能被回写守卫跳过
    expect(result.unsettledOrderCount).toBe(0)
    expect(state.orders[0].status).toBe('settled')
    expect(state.commissionRows[0].status).toBe('paid')
  })

  it('legacy_team_payout 历史批次订单不由团队尾款回写 settled', async () => {
    const state = makeState({
      header: baseHeader({ status: 'confirmed', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      orders: [baseOrder({ status: 'pending_payment', payoutBatchId: 'b-legacy' })],
      legacyBatchIds: ['b-legacy'],
      commissionRows: [{ orderId: 'o1', status: 'pending', paidAt: null }],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 1300,
      ...VOUCHER,
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.unsettledOrderCount).toBe(1)
    expect(state.orders[0].status).toBe('pending_payment')
    expect(state.commissionRows[0].status).toBe('pending')
  })
})

describe('团队尾款双重前置（§12.7）', () => {
  const batch = (overrides: Row = {}): Row => ({
    id: 'b1',
    batchNo: 'B20261123001',
    status: 'completed',
    fundingConfirmedAt: '2026-11-23 09:30:00',
    fundingConfirmedBy: 'admin1',
    ...overrides,
  })

  it('批次未复核通过：确认被 409 语义拦截（BATCH_NOT_REVIEWED），快照保持 draft', async () => {
    const state = makeState({
      header: baseHeader({ status: 'draft', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      batches: [batch({ status: 'funded_pending_review', fundingConfirmedAt: null, fundingConfirmedBy: null })],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('BATCH_NOT_REVIEWED')
    expect(result.missingConditions).toEqual(['REVIEW', 'FUNDING'])
    expect(state.header.status).toBe('draft')
  })

  it('已复核但未交款确认：确认被拦截（BATCH_FUNDING_NOT_CONFIRMED）', async () => {
    const state = makeState({
      header: baseHeader({ status: 'draft', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      batches: [batch({ fundingConfirmedAt: null, fundingConfirmedBy: '' })],
    })
    install(state)

    const result = await confirmTeamTailSettlement({
      id: 'tts1',
      remark: '',
      carryoverMemo: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('BATCH_FUNDING_NOT_CONFIRMED')
    expect(result.missingConditions).toEqual(['FUNDING'])
  })

  it('确认后批次被撤销再打款：打款事务内二次校验仍拦截，订单与结算单零变化', async () => {
    const state = makeState({
      header: baseHeader({ status: 'confirmed', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      orders: [baseOrder({ status: 'pending_payment' })],
    })
    install(state)

    // 竞态：确认之后、打款之前批次撤销（复核与交款确认同时失效）
    state.batches[0] = batch({
      status: 'pending_funding',
      fundingConfirmedAt: null,
      fundingConfirmedBy: null,
    })

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 1300,
      voucherId: 'v1',
      voucherNo: 'SN20261123001',
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('BATCH_NOT_REVIEWED')
    expect(state.header.status).toBe('confirmed')
    expect(state.orders[0].status).toBe('pending_payment')
    expect(state.commissionRows[0].status).toBe('pending')
  })

  it('源批次缺失：打款被拦截（BATCH_MISSING）', async () => {
    const state = makeState({
      header: baseHeader({ status: 'confirmed', netAmountCents: 1300 }),
      items: [baseItem({ snapshotTailCents: 1300, qualifiedTailCents: 1300, netCents: 1300 })],
      orders: [baseOrder({ status: 'pending_payment' })],
      batches: [],
    })
    install(state)

    const result = await payTeamTailSettlement({
      id: 'tts1',
      amountCents: 1300,
      voucherId: 'v1',
      voucherNo: 'SN20261123001',
      remark: '',
      operator: ADMIN,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('BATCH_MISSING')
    expect(state.header.status).toBe('confirmed')
  })
})
