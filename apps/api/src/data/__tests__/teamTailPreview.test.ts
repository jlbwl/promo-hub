import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../../db.js', () => dbMocks)

import {
  computeTeamTailPreview,
  type TeamTailPreviewActionRow,
  type TeamTailPreviewMemberRow,
  type TeamTailPreviewRefundRow,
  type TeamTailPreviewSettlementRow,
} from '../teamTailPreview.js'
import type { SettlementBatchRow } from '../settlement.js'

const batch = {
  id: 'b1',
  batchNo: 'JS20261120001',
  status: 'completed',
  settleMode: 'manager_only',
  managerId: 'm1',
  managerNameSnapshot: '经理A',
  completedAt: '2026-11-20 10:00:00',
  fundingConfirmedAt: '2026-11-20 09:00:00',
} as SettlementBatchRow

function member(overrides: Partial<TeamTailPreviewMemberRow>): TeamTailPreviewMemberRow {
  return {
    orderId: 'o1',
    managerId: 'm1',
    teamName: '团队A',
    orderStatus: 'approved',
    completedAt: '2026-11-20 12:00:00',
    payoutBatchId: 'b1',
    deleted: 0,
    productName: '产品',
    optionLabel: '',
    snapshotId: 'snap_1',
    snapshotPrepayCents: 0,
    snapshotTailCents: 1000,
    ...overrides,
  }
}

function settlement(
  overrides: Partial<TeamTailPreviewSettlementRow> & { id: string; orderId: string }
): TeamTailPreviewSettlementRow {
  return {
    settleStage: 'prepay',
    amountCents: 0,
    direction: 1,
    offsetOrderId: '',
    ...overrides,
  }
}

function run(params: {
  members: TeamTailPreviewMemberRow[]
  settlements?: TeamTailPreviewSettlementRow[]
  actions?: TeamTailPreviewActionRow[]
  refunds?: TeamTailPreviewRefundRow[]
}) {
  return computeTeamTailPreview({
    batch,
    members: params.members,
    settlements: params.settlements || [],
    actions: params.actions || [],
    refunds: params.refunds || [],
    now: '2026-11-21 10:00:00',
  })
}

describe('团队尾款预览（只读聚合口径）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('完成时间按 ISO 瞬时输出（北京时间 15:32:48 对应 07:32:48Z）', () => {
    // mysql2 以 +08:00 解析 DATETIME：北京时间 2026-11-27 15:32:48 对应 epoch 07:32:48Z
    const result = run({
      members: [
        member({
          orderId: 'o_tz',
          completedAt: new Date('2026-11-27T07:32:48Z') as unknown as string,
        }),
      ],
    })

    expect(result.orders[0].completedAt).toBe('2026-11-27T07:32:48.000Z')
  })

  it('合格单取快照尾款，已付尾款从应付中扣除', () => {
    const result = run({
      members: [
        member({ orderId: 'o1' }),
        member({ orderId: 'o2', snapshotTailCents: 800 }),
      ],
      settlements: [
        settlement({
          id: 's_tail_o2',
          orderId: 'o2',
          settleStage: 'tail',
          amountCents: 300,
        }),
      ],
      actions: [{ settlementId: 's_tail_o2', action: 'mark_paid' }],
    })

    const team = result.teams[0]
    expect(team.qualifiedCount).toBe(2)
    expect(team.qualifiedTailCents).toBe(1800)
    expect(team.paidTailDeductionCents).toBe(300)
    expect(team.netAmountCents).toBe(1500)
    expect(team.settlementDirection).toBe('payable')
  })

  it('驳回单按已付预付减退款，未打款预付不扣减', () => {
    const result = run({
      members: [
        member({ orderId: 'r1', orderStatus: 'rejected', snapshotTailCents: 0 }),
        member({ orderId: 'r2', orderStatus: 'rejected', snapshotTailCents: 0 }),
      ],
      settlements: [
        settlement({ id: 's_r1', orderId: 'r1', amountCents: 300 }),
        // r2 未打款，无结算流水
      ],
      actions: [{ settlementId: 's_r1', action: 'mark_paid' }],
      refunds: [{ orderId: 'r1', refundCents: 100 }],
    })

    const team = result.teams[0]
    expect(team.rejectedCount).toBe(2)
    expect(team.rejectedPaidPrepayCents).toBe(300)
    expect(team.refundedCents).toBe(100)
    expect(team.rejectedDeductionCents).toBe(200)
    expect(team.netAmountCents).toBe(-200)
    expect(team.settlementDirection).toBe('carryover')
    expect(team.carryoverCents).toBe(200)
  })

  it('已退款与已冲正不重复扣减；历史缺退款记录时按冲正兜底', () => {
    const result = run({
      members: [
        member({ orderId: 'r1', orderStatus: 'rejected', snapshotTailCents: 0 }),
        member({ orderId: 'r2', orderStatus: 'rejected', snapshotTailCents: 0 }),
        member({ orderId: 'r3', orderStatus: 'rejected', snapshotTailCents: 0 }),
      ],
      settlements: [
        settlement({ id: 's_r1', orderId: 'r1', amountCents: 500 }),
        settlement({
          id: 's_rev_r1',
          orderId: 'r1',
          settleStage: 'reversal',
          amountCents: -500,
          direction: -1,
        }),
        settlement({ id: 's_r2', orderId: 'r2', amountCents: 300 }),
        settlement({
          id: 's_rev_r2',
          orderId: 'r2',
          settleStage: 'reversal',
          amountCents: -300,
          direction: -1,
        }),
        settlement({ id: 's_r3', orderId: 'r3', amountCents: 300 }),
        settlement({
          id: 's_rev_r3',
          orderId: 'r3',
          settleStage: 'reversal',
          amountCents: -100,
          direction: -1,
        }),
      ],
      // r2/r3 为历史数据：有冲正流水但未登记退款，操作状态仍为 paid
      actions: [
        { settlementId: 's_r1', action: 'mark_paid' },
        { settlementId: 's_r1', action: 'reverse' },
        { settlementId: 's_r2', action: 'mark_paid' },
        { settlementId: 's_r3', action: 'mark_paid' },
      ],
      refunds: [{ orderId: 'r1', refundCents: 500 }],
    })

    // r1：已冲正使预付不再计为已付；r2：无退款记录时按冲正全额扣；r3：部分冲正按差额扣
    expect(result.teams[0].rejectedDeductionCents).toBe(200)
  })

  it('抵扣回收按 offsetOrderId 归集并封顶，不超扣', () => {
    const result = run({
      members: [
        member({ orderId: 'r1', orderStatus: 'rejected', snapshotTailCents: 0 }),
        member({ orderId: 'q1' }),
      ],
      settlements: [
        settlement({ id: 's_r1', orderId: 'r1', amountCents: 500 }),
        // 抵扣流水记在应付订单 q1 上，offsetOrderId 指向欠款单 r1
        settlement({
          id: 's_off_r1',
          orderId: 'q1',
          settleStage: 'reversal',
          amountCents: -800,
          direction: -1,
          offsetOrderId: 'r1',
        }),
      ],
      actions: [{ settlementId: 's_r1', action: 'mark_paid' }],
    })

    const rejected = result.orders.find((order) => order.orderId === 'r1')
    expect(rejected?.offsetRecoveredCents).toBe(500)
    expect(rejected?.deductionCents).toBe(0)
  })

  it('未完成订单计为未到期，不进入净额', () => {
    const result = run({
      members: [
        member({ orderId: 'q1', completedAt: null, snapshotTailCents: 2000 }),
      ],
    })

    const team = result.teams[0]
    expect(team.qualifiedCount).toBe(0)
    expect(team.pendingCount).toBe(1)
    expect(team.pendingTailCents).toBe(2000)
    expect(team.netAmountCents).toBe(0)
  })

  it('成员已释放与缺少快照的订单不计金额，标记异常', () => {
    const result = run({
      members: [
        member({ orderId: 'x1', payoutBatchId: null }),
        member({ orderId: 'x2', snapshotId: null, snapshotTailCents: null }),
      ],
    })

    expect(result.orders.map((order) => order.kind)).toEqual(['exception', 'exception'])
    expect(result.totals.exceptionCount).toBe(2)
    expect(result.totals.netAmountCents).toBe(0)
  })

  it('快照存在但尾款为 0 的订单按合格单计入，不误判为缺少快照', () => {
    const result = run({
      members: [member({ orderId: 'z1', snapshotTailCents: 0 })],
    })

    expect(result.orders[0].kind).toBe('qualified')
    expect(result.teams[0].qualifiedCount).toBe(1)
    expect(result.teams[0].netAmountCents).toBe(0)
  })

  it('合格单预付未打款：全额并入尾款并留痕 0 预付', () => {
    const result = run({
      members: [
        member({ orderId: 'q1', snapshotPrepayCents: 360, snapshotTailCents: 240 }),
      ],
      settlements: [
        settlement({ id: 's_prepay_q1', orderId: 'q1', settleStage: 'prepay', amountCents: 360 }),
        settlement({ id: 's_tail_q1', orderId: 'q1', settleStage: 'tail', amountCents: 240 }),
      ],
      // 预付只有生成流水、从未 mark_paid
    })

    const order = result.orders[0]
    expect(order.prepayStatus).toBe('pending')
    expect(order.prepayRolledIntoTailCents).toBe(360)
    expect(order.qualifiedTailCents).toBe(600)
    expect(order.netCents).toBe(600)
    expect(result.teams[0].prepayRolledIntoTailCents).toBe(360)
    expect(result.totals.prepayRolledIntoTailCents).toBe(360)
    // 金额守恒：快照预付 + 快照尾款 = 本次应结
    expect(order.snapshotPrepayCents + order.snapshotTailCents).toBe(order.qualifiedTailCents)
  })

  it('合格单预付已打款：不并入尾款，只结快照尾款', () => {
    const result = run({
      members: [
        member({ orderId: 'q1', snapshotPrepayCents: 360, snapshotTailCents: 240 }),
      ],
      settlements: [
        settlement({ id: 's_prepay_q1', orderId: 'q1', settleStage: 'prepay', amountCents: 360 }),
        settlement({ id: 's_tail_q1', orderId: 'q1', settleStage: 'tail', amountCents: 240 }),
      ],
      actions: [{ settlementId: 's_prepay_q1', action: 'mark_paid' }],
    })

    const order = result.orders[0]
    expect(order.prepayStatus).toBe('paid')
    expect(order.prepayRolledIntoTailCents).toBe(0)
    expect(order.qualifiedTailCents).toBe(240)
    expect(result.totals.netAmountCents).toBe(240)
  })

  it('合格单预付已抵扣：价值已交付，不重复并入尾款', () => {
    const result = run({
      members: [
        member({ orderId: 'q1', snapshotPrepayCents: 360, snapshotTailCents: 240 }),
      ],
      settlements: [
        settlement({ id: 's_prepay_q1', orderId: 'q1', settleStage: 'prepay', amountCents: 360 }),
        settlement({ id: 's_tail_q1', orderId: 'q1', settleStage: 'tail', amountCents: 240 }),
      ],
      actions: [{ settlementId: 's_prepay_q1', action: 'offset' }],
    })

    const order = result.orders[0]
    expect(order.prepayStatus).toBe('offset')
    expect(order.prepayRolledIntoTailCents).toBe(0)
    expect(order.qualifiedTailCents).toBe(240)
  })

  it('未完成订单的潜在尾款同样包含未打款预付', () => {
    const result = run({
      members: [
        member({
          orderId: 'p1',
          completedAt: null,
          snapshotPrepayCents: 360,
          snapshotTailCents: 240,
        }),
      ],
    })

    const order = result.orders[0]
    expect(order.kind).toBe('pending')
    expect(order.prepayRolledIntoTailCents).toBe(360)
    expect(order.pendingTailCents).toBe(600)
    expect(result.teams[0].pendingTailCents).toBe(600)
    expect(result.teams[0].netAmountCents).toBe(0)
  })
})
