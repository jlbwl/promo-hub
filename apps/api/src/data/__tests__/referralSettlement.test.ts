import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const referralMocks = vi.hoisted(() => ({
  addWalletPendingTx: vi.fn(),
  countInviteeSettledOrdersTx: vi.fn(),
  ensureWalletRowTx: vi.fn(),
  findRelationByInviteeForUpdateTx: vi.fn(),
  getReferralSettings: vi.fn(),
  getUserLevelTx: vi.fn(),
  grantNode2Tx: vi.fn(),
  insertWalletRecordIgnoreTx: vi.fn(),
}))

vi.mock('../referral.js', () => referralMocks)

import {
  reverseReferralOnOrderRejectedTx,
  settleReferralForOrderTx,
} from '../referralSettlement.js'

const conn = { query: vi.fn() }

const order = {
  id: 'o1',
  userId: 'invitee1',
  status: 'settled',
  productPriceCents: 100000,
  productPrice: 1000,
}

const relation = {
  id: 'rel1',
  inviterId: 'inviter1',
  inviteeId: 'invitee1',
  status: 'active',
  node2Status: 'granted',
  boundAt: '2026-11-01 00:00:00',
  activatedAt: '2026-11-10 00:00:00',
}

const settings = {
  node2RewardCents: 10000,
  node2OrderTarget: 3,
  node2WindowDays: 90,
  withdrawBatchDays: '10,25',
}

const level = { userId: 'inviter1', currentLevelCode: 'silver', commissionRateBps: 1200 }

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.REFERRAL_SHARE_ENABLED
  delete process.env.REFERRAL_SHARE_MODE
  referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue(relation)
  referralMocks.getUserLevelTx.mockResolvedValue(level)
  referralMocks.getReferralSettings.mockResolvedValue(settings)
  referralMocks.countInviteeSettledOrdersTx.mockResolvedValue(3)
  referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(true)
  referralMocks.grantNode2Tx.mockResolvedValue(true)
})

afterEach(() => {
  delete process.env.REFERRAL_SHARE_ENABLED
  delete process.env.REFERRAL_SHARE_MODE
})

function enableLive(): void {
  process.env.REFERRAL_SHARE_ENABLED = 'true'
  process.env.REFERRAL_SHARE_MODE = 'live'
}

function enableShadow(): void {
  process.env.REFERRAL_SHARE_ENABLED = 'true'
  process.env.REFERRAL_SHARE_MODE = 'shadow'
}

describe('订单结算拉新入账', () => {
  it('开关关闭时不读订单也不写流水', async () => {
    await settleReferralForOrderTx(conn as never, 'o1')

    expect(conn.query).not.toHaveBeenCalled()
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('live 模式按邀请人等级写 pending 分成并入钱包待结算', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        type: 'referral_share',
        userId: 'inviter1',
        amountCents: 12000,
        status: 'pending',
        orderId: 'o1',
        inviteeId: 'invitee1',
        inviteRelationId: 'rel1',
        rateBps: 1200,
        isShadow: false,
        idempotencyKey: 'share:o1',
      })
    )
    expect(referralMocks.addWalletPendingTx).toHaveBeenCalledWith(conn, 'inviter1', 12000)
  })

  it('历史订单 productPriceCents 为 NULL 时回退 productPrice，金额不漂移', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([
      [{ ...order, productPriceCents: null, productPrice: 199 }],
    ])

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        amountCents: 2388,
        calcSnapshot: expect.objectContaining({
          orderPriceCents: 19900,
          rateBps: 1200,
        }),
      })
    )
  })

  it('同一订单重复结算被幂等键拦截，不重复加余额', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.insertWalletRecordIgnoreTx.mockResolvedValue(false)

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(referralMocks.addWalletPendingTx).not.toHaveBeenCalled()
  })

  it('订单非 settled 或关系非 active 时不入账', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[{ ...order, status: 'approved' }]])

    await settleReferralForOrderTx(conn as never, 'o1')
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()

    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({
      ...relation,
      status: 'canceled',
    })
    await settleReferralForOrderTx(conn as never, 'o1')
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('无等级或 0 分成率时不写分成流水', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.getUserLevelTx.mockResolvedValue(null)

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('节点 2 达标时 live 模式写奖励并推进关系状态', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({
      ...relation,
      node2Status: 'waiting',
    })

    await settleReferralForOrderTx(conn as never, 'o1')

    const node2Call = referralMocks.insertWalletRecordIgnoreTx.mock.calls.find(
      (call) => (call[1] as { type: string }).type === 'invite_node2'
    )
    expect(node2Call?.[1]).toMatchObject({
      amountCents: 10000,
      status: 'pending',
      idempotencyKey: 'node2:rel1',
      isShadow: false,
    })
    expect(referralMocks.addWalletPendingTx).toHaveBeenCalledWith(conn, 'inviter1', 10000)
    expect(referralMocks.grantNode2Tx).toHaveBeenCalledWith(conn, 'rel1', 10000, 'o1')
    expect(referralMocks.countInviteeSettledOrdersTx).toHaveBeenCalledWith(
      conn,
      'invitee1',
      '2026-11-10 00:00:00',
      90
    )
  })

  it('节点 2 窗口从节点 1 审核通过时间起算，未激活关系不发奖励', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({
      ...relation,
      node2Status: 'waiting',
      activatedAt: null,
    })

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(referralMocks.countInviteeSettledOrdersTx).not.toHaveBeenCalled()
    expect(
      referralMocks.insertWalletRecordIgnoreTx.mock.calls.some(
        (call) => (call[1] as { type: string }).type === 'invite_node2'
      )
    ).toBe(false)
    expect(referralMocks.grantNode2Tx).not.toHaveBeenCalled()
  })

  it('节点 2 单量未达标时不发奖励', async () => {
    enableLive()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({
      ...relation,
      node2Status: 'waiting',
    })
    referralMocks.countInviteeSettledOrdersTx.mockResolvedValue(2)

    await settleReferralForOrderTx(conn as never, 'o1')

    expect(
      referralMocks.insertWalletRecordIgnoreTx.mock.calls.some(
        (call) => (call[1] as { type: string }).type === 'invite_node2'
      )
    ).toBe(false)
    expect(referralMocks.grantNode2Tx).not.toHaveBeenCalled()
  })

  it('shadow 模式只写影子流水，不动余额也不推进节点 2', async () => {
    enableShadow()
    conn.query.mockResolvedValueOnce([[order]])
    referralMocks.findRelationByInviteeForUpdateTx.mockResolvedValue({
      ...relation,
      node2Status: 'waiting',
    })

    await settleReferralForOrderTx(conn as never, 'o1')

    const calls = referralMocks.insertWalletRecordIgnoreTx.mock.calls
    expect(calls.some((call) => (call[1] as { idempotencyKey: string }).idempotencyKey === 'shadow:share:o1')).toBe(true)
    expect(calls.some((call) => (call[1] as { idempotencyKey: string }).idempotencyKey === 'shadow:node2:rel1')).toBe(true)
    for (const call of calls) {
      expect(call[1]).toMatchObject({ isShadow: true })
    }
    expect(referralMocks.addWalletPendingTx).not.toHaveBeenCalled()
    expect(referralMocks.grantNode2Tx).not.toHaveBeenCalled()
  })
})

describe('订单驳回冲正', () => {
  const pendingShare = {
    id: 'wr_share',
    userId: 'inviter1',
    amountCents: 12000,
    status: 'pending',
    orderId: 'o1',
    inviteeId: 'invitee1',
    inviteRelationId: 'rel1',
    rateBps: 1200,
    isShadow: 0,
  }

  it('pending 分成直接作废并扣减待结算余额', async () => {
    conn.query.mockResolvedValueOnce([[pendingShare]]).mockResolvedValue({ affectedRows: 1 })

    await reverseReferralOnOrderRejectedTx(conn as never, 'o1')

    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining("status = 'canceled'"),
      ['wr_share']
    )
    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining('pendingCents = pendingCents - ?'),
      [12000, 'inviter1']
    )
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })

  it('available 分成追加负向流水并扣减可用余额', async () => {
    conn.query
      .mockResolvedValueOnce([[{ ...pendingShare, status: 'available' }]])
      .mockResolvedValue({ affectedRows: 1 })

    await reverseReferralOnOrderRejectedTx(conn as never, 'o1')

    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        type: 'referral_reversal',
        direction: -1,
        amountCents: 12000,
        status: 'available',
        idempotencyKey: 'reversal:o1',
      })
    )
    expect(conn.query).toHaveBeenCalledWith(
      expect.stringContaining('availableCents = availableCents - ?'),
      [12000, 'inviter1']
    )
  })

  it('shadow 分成的冲正只写记录，不动余额', async () => {
    conn.query
      .mockResolvedValueOnce([[{ ...pendingShare, status: 'available', isShadow: 1 }]])
      .mockResolvedValue({ affectedRows: 1 })

    await reverseReferralOnOrderRejectedTx(conn as never, 'o1')

    expect(referralMocks.insertWalletRecordIgnoreTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({ idempotencyKey: 'shadow:reversal:o1', isShadow: true })
    )
    expect(
      conn.query.mock.calls.some((call) =>
        String(call[0]).includes('availableCents = availableCents - ?')
      )
    ).toBe(false)
  })

  it('无分成流水或已冲正的不重复处理', async () => {
    conn.query.mockResolvedValueOnce([[]])

    await reverseReferralOnOrderRejectedTx(conn as never, 'o1')
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()

    conn.query.mockResolvedValueOnce([[{ ...pendingShare, status: 'canceled' }]])
    await reverseReferralOnOrderRejectedTx(conn as never, 'o1')
    expect(referralMocks.insertWalletRecordIgnoreTx).not.toHaveBeenCalled()
  })
})