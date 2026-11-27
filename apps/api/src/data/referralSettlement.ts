import { randomUUID } from 'node:crypto'
import type { PoolConnection } from 'mysql2/promise'
import { referralFlags } from '../config/referral.js'
import { nextWithdrawBatchDateKey } from '../utils/referralTime.js'
import {
  addWalletPendingTx,
  countInviteeSettledOrdersTx,
  ensureWalletRowTx,
  findRelationByInviteeForUpdateTx,
  getReferralSettings,
  getUserLevelTx,
  grantNode2Tx,
  insertWalletRecordIgnoreTx,
  type InviteRelationRow,
  type ReferralSettingsRow,
  type UserLevelRow,
} from './referral.js'

type TxConn = PoolConnection

interface SettledOrderRow {
  id: string
  userId: string
  status: string
  productPriceCents: number | string | null
  productPrice: number | string | null
}

interface WalletRecordRow {
  id: string
  userId: string
  amountCents: number | string
  status: string
  orderId: string
  inviteeId: string
  inviteRelationId: string
  rateBps: number | string
  isShadow: number | boolean
}

interface NormalizedSettlementSettings {
  node2RewardCents: number
  node2OrderTarget: number
  node2WindowDays: number
  withdrawBatchDays: string
}

const DEFAULT_NODE2_REWARD_CENTS = 10000
const DEFAULT_NODE2_ORDER_TARGET = 3
const DEFAULT_NODE2_WINDOW_DAYS = 90
const DEFAULT_WITHDRAW_BATCH_DAYS = '10,25'

const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`

function normalizeSettings(row: ReferralSettingsRow | null): NormalizedSettlementSettings {
  return {
    node2RewardCents: Number(row?.node2RewardCents ?? DEFAULT_NODE2_REWARD_CENTS),
    node2OrderTarget: Number(row?.node2OrderTarget ?? DEFAULT_NODE2_ORDER_TARGET),
    node2WindowDays: Number(row?.node2WindowDays ?? DEFAULT_NODE2_WINDOW_DAYS),
    withdrawBatchDays: String(row?.withdrawBatchDays || DEFAULT_WITHDRAW_BATCH_DAYS),
  }
}

/** 开关关闭时不产生任何流水；shadow 只写流水不动余额 */
function resolveShareMode(): { active: boolean; shadow: boolean } {
  if (!referralFlags.shareEnabled) return { active: false, shadow: false }
  const mode = referralFlags.shareMode
  if (mode === 'off') return { active: false, shadow: false }
  return { active: true, shadow: mode === 'shadow' }
}

function priceCentsOf(order: SettledOrderRow): number {
  const rawCents = order.productPriceCents
  if (rawCents !== null && rawCents !== undefined && String(rawCents).trim() !== '') {
    const cents = Number(rawCents)
    if (Number.isFinite(cents) && cents >= 0) return Math.round(cents)
  }
  const yuan = Number(order.productPrice)
  return Number.isFinite(yuan) && yuan > 0 ? Math.round(yuan * 100) : 0
}

async function readSettledOrderTx(conn: TxConn, orderId: string): Promise<SettledOrderRow | null> {
  const [rows] = await conn.query(
    `SELECT id, userId, status, productPriceCents, productPrice
       FROM orders WHERE id = ? AND deleted = 0 LIMIT 1`,
    [orderId]
  )
  return ((rows as SettledOrderRow[])[0] as SettledOrderRow | undefined) || null
}

async function creditShareTx(
  conn: TxConn,
  input: {
    order: SettledOrderRow
    relation: InviteRelationRow
    level: UserLevelRow | null
    settings: NormalizedSettlementSettings
    shadow: boolean
  }
): Promise<boolean> {
  const priceCents = priceCentsOf(input.order)
  const rateBps = Number(input.level?.commissionRateBps ?? 0)
  if (priceCents <= 0 || !Number.isFinite(rateBps) || rateBps <= 0) return false
  const amountCents = Math.round((priceCents * rateBps) / 10000)
  if (amountCents <= 0) return false

  const settleDate = nextWithdrawBatchDateKey(input.settings.withdrawBatchDays)
  const inserted = await insertWalletRecordIgnoreTx(conn, {
    id: newId('wr'),
    userId: input.relation.inviterId,
    type: 'referral_share',
    amountCents,
    status: 'pending',
    settleDate,
    orderId: input.order.id,
    inviteeId: input.order.userId,
    inviteRelationId: input.relation.id,
    rateBps,
    isShadow: input.shadow,
    calcSnapshot: {
      schemaVersion: 1,
      orderPriceCents: priceCents,
      rateBps,
      levelCode: input.level?.currentLevelCode || '',
      mode: input.shadow ? 'shadow' : 'live',
    },
    idempotencyKey: `${input.shadow ? 'shadow:' : ''}share:${input.order.id}`,
    remark: '订单结算分成',
    createdBy: 'system',
  })
  if (inserted && !input.shadow) {
    await ensureWalletRowTx(conn, input.relation.inviterId)
    await addWalletPendingTx(conn, input.relation.inviterId, amountCents)
  }
  return inserted
}

async function grantNode2IfReadyTx(
  conn: TxConn,
  input: {
    order: SettledOrderRow
    relation: InviteRelationRow
    settings: NormalizedSettlementSettings
    shadow: boolean
  }
): Promise<boolean> {
  if (input.relation.node2Status !== 'waiting') return false
  if (!input.relation.activatedAt) return false
  if (input.settings.node2RewardCents <= 0) return false
  const settledCount = await countInviteeSettledOrdersTx(
    conn,
    input.order.userId,
    input.relation.activatedAt,
    input.settings.node2WindowDays
  )
  if (settledCount < input.settings.node2OrderTarget) return false

  const settleDate = nextWithdrawBatchDateKey(input.settings.withdrawBatchDays)
  const inserted = await insertWalletRecordIgnoreTx(conn, {
    id: newId('wr'),
    userId: input.relation.inviterId,
    type: 'invite_node2',
    amountCents: input.settings.node2RewardCents,
    status: 'pending',
    settleDate,
    orderId: input.order.id,
    inviteeId: input.order.userId,
    inviteRelationId: input.relation.id,
    isShadow: input.shadow,
    calcSnapshot: {
      schemaVersion: 1,
      node: 2,
      rewardCents: input.settings.node2RewardCents,
      settledOrderCount: settledCount,
      target: input.settings.node2OrderTarget,
      windowDays: input.settings.node2WindowDays,
      mode: input.shadow ? 'shadow' : 'live',
    },
    idempotencyKey: `${input.shadow ? 'shadow:' : ''}node2:${input.relation.id}`,
    remark: '累计结算单量达标奖励',
    createdBy: 'system',
  })
  if (inserted && !input.shadow) {
    await ensureWalletRowTx(conn, input.relation.inviterId)
    await addWalletPendingTx(conn, input.relation.inviterId, input.settings.node2RewardCents)
  }
  // 影子模式不推进关系状态，避免占用实盘里程碑
  if (!input.shadow) {
    await grantNode2Tx(conn, input.relation.id, input.settings.node2RewardCents, input.order.id)
  }
  return inserted
}

/**
 * 订单进入 settled 后的拉新入账钩子，必须由调用方在同一事务内执行。
 * - 分成：关系 active 且下单人为被邀请人时，按邀请人锁定分成率写 pending 流水；
 * - 节点 2：节点 1 审核通过后 90 天窗口内结算单量达到目标且仍 waiting 时写 pending 奖励并置 granted；
 * - shadow 模式仅写流水，不改余额、不推进节点 2 关系状态。
 */
export async function settleReferralForOrderTx(conn: TxConn, orderId: string): Promise<void> {
  const mode = resolveShareMode()
  if (!mode.active) return

  const order = await readSettledOrderTx(conn, orderId)
  if (!order || order.status !== 'settled') return

  const relation = await findRelationByInviteeForUpdateTx(conn, order.userId)
  if (!relation || relation.status !== 'active') return

  const [level, settingsRow] = await Promise.all([
    getUserLevelTx(conn, relation.inviterId),
    getReferralSettings(conn),
  ])
  const settings = normalizeSettings(settingsRow)

  await creditShareTx(conn, { order, relation, level, settings, shadow: mode.shadow })
  await grantNode2IfReadyTx(conn, { order, relation, settings, shadow: mode.shadow })
}

async function findShareRecordTx(conn: TxConn, orderId: string): Promise<WalletRecordRow | null> {
  const [rows] = await conn.query(
    `SELECT id, userId, amountCents, status, orderId, inviteeId, inviteRelationId, rateBps, isShadow
       FROM wallet_record
      WHERE orderId = ? AND type = 'referral_share'
      ORDER BY isShadow ASC, id ASC
      LIMIT 1 FOR UPDATE`,
    [orderId]
  )
  return ((rows as WalletRecordRow[])[0] as WalletRecordRow | undefined) || null
}

/**
 * 订单驳回冲正：
 * - 分成仍 pending：直接置 canceled，不动余额；
 * - 分成已 available：保留原流水，追加 direction=-1 的 referral_reversal，available 允许变负；
 * - 幂等键固定 `reversal:{orderId}`，已冲正直接返回。
 */
export async function reverseReferralOnOrderRejectedTx(
  conn: TxConn,
  orderId: string
): Promise<void> {
  const share = await findShareRecordTx(conn, orderId)
  if (!share) return

  const shadow = Boolean(Number(share.isShadow))
  const amountCents = Number(share.amountCents) || 0
  if (amountCents <= 0) return

  if (share.status === 'pending') {
    await conn.query(
      "UPDATE wallet_record SET status = 'canceled', updatedAt = NOW() WHERE id = ? AND status = 'pending'",
      [share.id]
    )
    if (!shadow) {
      await conn.query(
        `UPDATE user_wallet
            SET pendingCents = pendingCents - ?, version = version + 1, updatedAt = NOW()
          WHERE userId = ?`,
        [amountCents, share.userId]
      )
    }
    return
  }

  if (share.status !== 'available') return

  const inserted = await insertWalletRecordIgnoreTx(conn, {
    id: newId('wr'),
    userId: share.userId,
    type: 'referral_reversal',
    amountCents,
    status: 'available',
    direction: -1,
    orderId,
    inviteeId: share.inviteeId,
    inviteRelationId: share.inviteRelationId,
    rateBps: Number(share.rateBps) || 0,
    isShadow: shadow,
    calcSnapshot: {
      schemaVersion: 1,
      reversalOf: share.id,
      reason: 'order_rejected',
      mode: shadow ? 'shadow' : 'live',
    },
    idempotencyKey: `${shadow ? 'shadow:' : ''}reversal:${orderId}`,
    remark: '订单驳回分成冲正',
    createdBy: 'system',
  })
  if (inserted && !shadow) {
    await conn.query(
      `UPDATE user_wallet
          SET availableCents = availableCents - ?, version = version + 1, updatedAt = NOW()
        WHERE userId = ?`,
      [amountCents, share.userId]
    )
  }
}