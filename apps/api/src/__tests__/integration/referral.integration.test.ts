/**
 * 拉新激励真实库联调（阶段 7）。
 *
 * 默认跳过。启用方式：
 *   RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration/referral.integration.test.ts
 *
 * 只连接本地独立测试库，开始前重建并跑全量迁移，结束后删库。
 * 覆盖：并发提现、驳回冲正三态、等级 10→9 边界、自邀失效、老账号归因零新增、
 * 影子逐单核验与对账订单定位。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql, { type Pool } from 'mysql2/promise'

vi.mock('../../utils/sms.js', () => ({ verifySmsCode: vi.fn(() => true) }))

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_DB_NAME || 'promo_hub_referral_integration_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const DB_CONFIG = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
}

const VALID_ID_CARD = '11010519491231002X'
const REFERRAL_ENV_KEYS = [
  'REFERRAL_BIND_ENABLED',
  'REFERRAL_NODE1_ENABLED',
  'REFERRAL_LEVEL_ENABLED',
  'REFERRAL_PREPAY_BONUS_ENABLED',
  'REFERRAL_SHARE_ENABLED',
  'REFERRAL_SHARE_MODE',
  'REFERRAL_WITHDRAW_ENABLED',
  'REFERRAL_JOBS_ENABLED',
  'REFERRAL_ENC_KEY',
  'REFERRAL_HMAC_KEY',
] as const
const originalEnv = Object.fromEntries(
  REFERRAL_ENV_KEYS.map((key) => [key, process.env[key]])
) as Record<(typeof REFERRAL_ENV_KEYS)[number], string | undefined>

type DbTestContext = {
  pool: Pool
  walletService: typeof import('../../services/WalletService.js').walletService
  referralService: typeof import('../../services/ReferralService.js').referralService
  levelService: typeof import('../../services/LevelService.js').levelService
  userService: typeof import('../../services/UserService.js').userService
  orderService: typeof import('../../services/OrderService.js').orderService
  settleReferralForOrderTx: typeof import('../../data/referralSettlement.js').settleReferralForOrderTx
  reverseReferralOnOrderRejectedTx: typeof import('../../data/referralSettlement.js').reverseReferralOnOrderRejectedTx
  withTransaction: typeof import('../../db.js').withTransaction
  hashIdCard: typeof import('../../utils/referralCrypto.js').hashIdCard
}

let ctx!: DbTestContext

async function recreateDatabase(): Promise<void> {
  const conn = await mysql.createConnection(DB_CONFIG)
  await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
  await conn.query(
    `CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  )
  await conn.end()
}

function runMigrations(): void {
  const knexBin = join(API_DIR, 'node_modules', '.bin', 'knex')
  const result = spawnSync(knexBin, ['migrate:latest'], {
    cwd: API_DIR,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_HOST: DB_CONFIG.host,
      DB_PORT: String(DB_CONFIG.port),
      DB_USER: DB_CONFIG.user,
      DB_PASSWORD: DB_CONFIG.password,
      DB_NAME,
    },
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `knex migrate:latest 失败（exit=${result.status}）\n${result.stdout || ''}\n${result.stderr || ''}`
    )
  }
}

async function dbQuery<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  const [rows] = await ctx.pool.query(sql, params)
  return rows as T[]
}

async function insertUser(id: string, phone: string): Promise<void> {
  await dbQuery(
    `INSERT INTO users (id, phone, nickname, status, loginMethods, createdAt, updatedAt)
     VALUES (?, ?, ?, 'active', ?, NOW(), NOW())`,
    [id, phone, id, JSON.stringify(['sms'])]
  )
}

async function insertWallet(
  userId: string,
  buckets: Partial<{
    availableCents: number
    pendingCents: number
    frozenCents: number
    withdrawnCents: number
  }> = {}
): Promise<void> {
  await dbQuery(
    `INSERT INTO user_wallet
       (userId, availableCents, pendingCents, frozenCents, withdrawnCents, version)
     VALUES (?, ?, ?, ?, ?, 0)`,
    [
      userId,
      buckets.availableCents ?? 0,
      buckets.pendingCents ?? 0,
      buckets.frozenCents ?? 0,
      buckets.withdrawnCents ?? 0,
    ]
  )
}

async function insertRecord(params: {
  id: string
  userId: string
  type: string
  amountCents: number
  status?: string
  direction?: number
  orderId?: string
  inviteeId?: string
  inviteRelationId?: string
  rateBps?: number
  isShadow?: boolean
  calcSnapshot?: unknown
  idempotencyKey?: string
  settleDate?: string | null
  createdAt?: string
}): Promise<void> {
  await dbQuery(
    `INSERT INTO wallet_record
       (id, userId, type, direction, amountCents, status, settleDate, orderId, inviteeId,
        inviteRelationId, rateBps, isShadow, calcSnapshot, idempotencyKey, remark, createdBy,
        createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'system',
        COALESCE(?, NOW()), COALESCE(?, NOW()))`,
    [
      params.id,
      params.userId,
      params.type,
      params.direction ?? 1,
      params.amountCents,
      params.status ?? 'available',
      params.settleDate ?? null,
      params.orderId ?? '',
      params.inviteeId ?? '',
      params.inviteRelationId ?? '',
      params.rateBps ?? 0,
      params.isShadow ? 1 : 0,
      params.calcSnapshot === undefined ? null : JSON.stringify(params.calcSnapshot),
      params.idempotencyKey ?? `it:${params.id}`,
      params.createdAt ?? null,
      params.createdAt ?? null,
    ]
  )
}

async function insertVerification(
  userId: string,
  idCardHash: string,
  status = 'approved'
): Promise<void> {
  await dbQuery(
    `INSERT INTO user_verification
       (id, userId, realNameMasked, idCardMasked, idCardHash, status, reviewedAt, createdAt, updatedAt)
     VALUES (?, ?, '张*', '110105********002X', ?, ?, IF(? = 'approved', NOW(), NULL), NOW(), NOW())`,
    [`uv_${userId}`, userId, idCardHash, status, status]
  )
}

async function insertRelation(params: {
  id: string
  inviterId: string
  inviteeId: string
  status?: string
  node1Status?: string
  node2Status?: string
  observeStatus?: string
  boundAt?: string
  activatedAt?: string | null
}): Promise<void> {
  const boundAt = params.boundAt ?? new Date()
  const activatedAt = params.activatedAt === undefined ? new Date() : params.activatedAt
  await dbQuery(
    `INSERT INTO invite_relation
       (id, inviterId, inviteeId, node1Status, node2Status, observeStatus, status, boundAt,
        activatedAt, identityFingerprint, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', NOW(), NOW())`,
    [
      params.id,
      params.inviterId,
      params.inviteeId,
      params.node1Status ?? 'passed',
      params.node2Status ?? 'granted',
      params.observeStatus ?? 'passed',
      params.status ?? 'active',
      boundAt,
      activatedAt,
    ]
  )
}

async function insertOrder(params: {
  id: string
  userId: string
  status?: string
  productPrice?: number
  productPriceCents?: number | null
  settledAt?: string | null
  createdAt?: string
}): Promise<void> {
  const status = params.status ?? 'settled'
  const createdAt = params.createdAt ?? new Date()
  const settledAt =
    params.settledAt !== undefined
      ? params.settledAt
      : status === 'settled'
        ? createdAt
        : null
  await dbQuery(
    `INSERT INTO orders
       (id, userId, status, productPrice, productPriceCents, settledAt, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.id,
      params.userId,
      status,
      params.productPrice ?? 100,
      params.productPriceCents === undefined ? 10000 : params.productPriceCents,
      settledAt,
      createdAt,
      settledAt ?? createdAt,
    ]
  )
}

async function insertProduct(params: {
  id: string
  price?: number
  prepayRatio?: number | null
  stock?: number
  status?: string
}): Promise<void> {
  const price = params.price ?? 100
  await dbQuery(
    `INSERT INTO products
       (id, title, price, priceCents, prepayRatio, status, stock, managerId, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'mgr_test', NOW(), NOW())`,
    [
      params.id,
      `测试商品-${params.id}`,
      price,
      Math.round(price * 100),
      params.prepayRatio ?? null,
      params.status ?? 'published',
      params.stock ?? 20,
    ]
  )
}

async function insertUserLevel(params: {
  userId: string
  levelCode?: string
  commissionRateBps?: number
  prepayBonusPoints?: number
  prepayFrozen?: boolean
}): Promise<void> {
  await dbQuery(
    `INSERT INTO user_level
       (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints,
        prepayFrozen, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      params.userId,
      params.levelCode ?? 'bronze',
      params.levelCode ?? 'bronze',
      params.commissionRateBps ?? 300,
      params.prepayBonusPoints ?? 0,
      params.prepayFrozen ? 1 : 0,
    ]
  )
}

async function updateUserLevel(
  userId: string,
  patch: { prepayBonusPoints?: number; prepayFrozen?: boolean }
): Promise<void> {
  await dbQuery(
    `UPDATE user_level
        SET prepayBonusPoints = COALESCE(?, prepayBonusPoints),
            prepayFrozen = COALESCE(?, prepayFrozen),
            updatedAt = NOW()
      WHERE userId = ?`,
    [
      patch.prepayBonusPoints ?? null,
      patch.prepayFrozen === undefined ? null : patch.prepayFrozen ? 1 : 0,
      userId,
    ]
  )
}

async function snapshotOfOrder(orderId: string): Promise<Record<string, unknown> | null> {
  const [row] = await dbQuery<Record<string, unknown>>(
    'SELECT * FROM commission_snapshots WHERE orderId = ? LIMIT 1',
    [orderId]
  )
  return row ?? null
}

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') return JSON.parse(value) as Record<string, unknown>
  return (value ?? {}) as Record<string, unknown>
}

async function insertInviteEvent(params: {
  id: string
  inviterId: string
  eventType: string
  createdAt: string
  code?: string
}): Promise<void> {
  await dbQuery(
    `INSERT INTO invite_event (id, eventType, code, inviterId, createdAt)
     VALUES (?, ?, ?, ?, ?)`,
    [params.id, params.eventType, params.code ?? '', params.inviterId, params.createdAt]
  )
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
}

function dateKey(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
}

async function insertCustomer(userId: string): Promise<void> {
  await dbQuery(
    `INSERT INTO customers
       (id, groupName, contactName, payMethod, alipayAccount, teamUserId, status, source,
        createdBy, createdAt, updatedAt)
     VALUES (?, ?, '张三', 'alipay', '13800001111', ?, 'active', 'manual', '', NOW(), NOW())`,
    [`cust_${userId}`, `团队-${userId}`, userId]
  )
}

async function insertInviteCode(
  id: string,
  userId: string,
  code: string,
  status = 'active'
): Promise<void> {
  await dbQuery(
    `INSERT INTO invite_code (id, userId, code, status, createdAt)
     VALUES (?, ?, ?, ?, NOW())`,
    [id, userId, code, status]
  )
}

async function relationOfInvitee(inviteeId: string): Promise<Record<string, unknown> | null> {
  const [row] = await dbQuery<Record<string, unknown>>(
    'SELECT * FROM invite_relation WHERE inviteeId = ? ORDER BY id DESC LIMIT 1',
    [inviteeId]
  )
  return row ?? null
}

async function recordsOf(
  userId: string,
  type: string,
  isShadow?: boolean
): Promise<Array<Record<string, unknown>>> {
  return dbQuery(
    `SELECT * FROM wallet_record
      WHERE userId = ? AND type = ?${isShadow === undefined ? '' : ' AND isShadow = ?'}
      ORDER BY id ASC`,
    isShadow === undefined ? [userId, type] : [userId, type, isShadow ? 1 : 0]
  )
}

async function walletOf(userId: string): Promise<Record<string, number>> {
  const [row] = await dbQuery<Record<string, number>>(
    'SELECT availableCents, pendingCents, frozenCents, withdrawnCents FROM user_wallet WHERE userId = ?',
    [userId]
  )
  return {
    availableCents: Number(row?.availableCents ?? 0),
    pendingCents: Number(row?.pendingCents ?? 0),
    frozenCents: Number(row?.frozenCents ?? 0),
    withdrawnCents: Number(row?.withdrawnCents ?? 0),
  }
}

async function recordNet(userId: string): Promise<number> {
  const [row] = await dbQuery<{ netCents: number | string }>(
    `SELECT COALESCE(SUM(CASE WHEN direction = 1 THEN amountCents ELSE -amountCents END), 0) AS netCents
       FROM wallet_record
      WHERE userId = ? AND status <> 'canceled' AND isShadow = 0`,
    [userId]
  )
  return Number(row?.netCents ?? 0)
}

function bucketSum(buckets: Record<string, number>): number {
  return (
    buckets.availableCents +
    buckets.pendingCents +
    buckets.frozenCents +
    buckets.withdrawnCents
  )
}

async function expectRejected(
  promise: Promise<unknown>,
  statusCode: number,
  message?: string
): Promise<void> {
  try {
    await promise
  } catch (error) {
    const err = error as { statusCode?: number; message?: string }
    expect(err.statusCode).toBe(statusCode)
    if (message) expect(err.message).toContain(message)
    return
  }
  throw new Error(`预期被拒绝（statusCode=${statusCode}），实际成功`)
}

describeDb('拉新激励真实库联调', () => {
  beforeAll(async () => {
    await recreateDatabase()
    runMigrations()

    process.env.DB_HOST = DB_CONFIG.host
    process.env.DB_PORT = String(DB_CONFIG.port)
    process.env.DB_USER = DB_CONFIG.user
    process.env.DB_PASSWORD = DB_CONFIG.password
    process.env.DB_NAME = DB_NAME
    process.env.NODE_ENV = 'test'
    process.env.REFERRAL_BIND_ENABLED = 'true'
    process.env.REFERRAL_NODE1_ENABLED = 'true'
    process.env.REFERRAL_LEVEL_ENABLED = 'true'
    process.env.REFERRAL_SHARE_ENABLED = 'true'
    process.env.REFERRAL_SHARE_MODE = 'live'
    process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
    process.env.REFERRAL_JOBS_ENABLED = 'false'
    process.env.REFERRAL_ENC_KEY = 'referral-integration-enc-key'
    process.env.REFERRAL_HMAC_KEY = 'referral-integration-hmac-key'

    const dbModule = await import('../../db.js')
    const walletModule = await import('../../services/WalletService.js')
    const referralModule = await import('../../services/ReferralService.js')
    const levelModule = await import('../../services/LevelService.js')
    const userModule = await import('../../services/UserService.js')
    const orderModule = await import('../../services/OrderService.js')
    const settlementModule = await import('../../data/referralSettlement.js')
    const cryptoModule = await import('../../utils/referralCrypto.js')

    ctx = {
      pool: dbModule.default,
      walletService: walletModule.walletService,
      referralService: referralModule.referralService,
      levelService: levelModule.levelService,
      userService: userModule.userService,
      orderService: orderModule.orderService,
      settleReferralForOrderTx: settlementModule.settleReferralForOrderTx,
      reverseReferralOnOrderRejectedTx: settlementModule.reverseReferralOnOrderRejectedTx,
      withTransaction: dbModule.withTransaction,
      hashIdCard: cryptoModule.hashIdCard,
    }
  }, 180_000)

  afterAll(async () => {
    if (ctx?.pool) await ctx.pool.end()
    for (const key of REFERRAL_ENV_KEYS) {
      const value = originalEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('场景 1：同一钱包并发两笔提现只成功一笔，余额不为负且资金守恒', async () => {
    const userId = 'u_concurrent'
    await insertUser(userId, '13900000001')
    await insertVerification(userId, ctx.hashIdCard('110105194912310021'))
    await insertCustomer(userId)
    await insertWallet(userId, { availableCents: 20000 })
    await insertRecord({
      id: 'wr_concurrent_seed',
      userId,
      type: 'invite_node1',
      amountCents: 20000,
    })

    const results = await Promise.allSettled([
      ctx.walletService.applyWithdraw({
        userId,
        amountCents: 15000,
        idempotencyKey: 'withdraw:concurrent:a',
      }),
      ctx.walletService.applyWithdraw({
        userId,
        amountCents: 15000,
        idempotencyKey: 'withdraw:concurrent:b',
      }),
    ])

    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((item) => item.status === 'rejected')).toHaveLength(1)
    const rejected = results.find((item) => item.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason.statusCode).toBe(400)
    expect(rejected.reason.message).toContain('可提现余额不足')

    const buckets = await walletOf(userId)
    expect(buckets).toEqual({
      availableCents: 5000,
      pendingCents: 0,
      frozenCents: 15000,
      withdrawnCents: 0,
    })
    expect(bucketSum(buckets)).toBe(20000)
    expect(await recordNet(userId)).toBe(20000)
    const applies = await dbQuery<{ total: number | string }>(
      "SELECT COUNT(*) AS total FROM withdraw_apply WHERE userId = ? AND status = 'applied'",
      [userId]
    )
    expect(Number(applies[0]?.total ?? 0)).toBe(1)
  })

  it('场景 2：驳回冲正覆盖 pending / available / 已提现欠款，且始终守恒', async () => {
    const pendingUser = 'u_reverse_pending'
    await insertUser(pendingUser, '13900000002')
    await insertWallet(pendingUser, { pendingCents: 3000 })
    await insertOrder({ id: 'ord_rev_pending', userId: 'invitee_rev_pending', status: 'rejected' })
    await insertRecord({
      id: 'wr_rev_pending',
      userId: pendingUser,
      type: 'referral_share',
      amountCents: 3000,
      status: 'pending',
      orderId: 'ord_rev_pending',
    })
    await ctx.withTransaction((conn) =>
      ctx.reverseReferralOnOrderRejectedTx(conn, 'ord_rev_pending')
    )
    expect(await walletOf(pendingUser)).toEqual({
      availableCents: 0,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })
    const [pendingShare] = await dbQuery<{ status: string }>(
      'SELECT status FROM wallet_record WHERE id = ?',
      ['wr_rev_pending']
    )
    expect(pendingShare?.status).toBe('canceled')
    expect(await recordNet(pendingUser)).toBe(0)

    const availableUser = 'u_reverse_available'
    await insertUser(availableUser, '13900000003')
    await insertWallet(availableUser, { availableCents: 5000 })
    await insertRecord({
      id: 'wr_rev_available_seed',
      userId: availableUser,
      type: 'invite_node1',
      amountCents: 2000,
    })
    await insertOrder({
      id: 'ord_rev_available',
      userId: 'invitee_rev_available',
      status: 'rejected',
    })
    await insertRecord({
      id: 'wr_rev_available',
      userId: availableUser,
      type: 'referral_share',
      amountCents: 3000,
      orderId: 'ord_rev_available',
    })
    await ctx.withTransaction((conn) =>
      ctx.reverseReferralOnOrderRejectedTx(conn, 'ord_rev_available')
    )
    const availableBuckets = await walletOf(availableUser)
    expect(availableBuckets.availableCents).toBe(2000)
    expect(bucketSum(availableBuckets)).toBe(2000)
    expect(await recordNet(availableUser)).toBe(2000)
    await ctx.withTransaction((conn) =>
      ctx.reverseReferralOnOrderRejectedTx(conn, 'ord_rev_available')
    )
    const reversals = await dbQuery<{ total: number | string }>(
      "SELECT COUNT(*) AS total FROM wallet_record WHERE orderId = ? AND type = 'referral_reversal'",
      ['ord_rev_available']
    )
    expect(Number(reversals[0]?.total ?? 0)).toBe(1)

    const withdrawnUser = 'u_reverse_withdrawn'
    await insertUser(withdrawnUser, '13900000004')
    await insertVerification(withdrawnUser, ctx.hashIdCard('110105194912310011'))
    await insertCustomer(withdrawnUser)
    await insertWallet(withdrawnUser, { withdrawnCents: 3000 })
    await insertOrder({
      id: 'ord_rev_withdrawn',
      userId: 'invitee_rev_withdrawn',
      status: 'rejected',
    })
    await insertRecord({
      id: 'wr_rev_withdrawn',
      userId: withdrawnUser,
      type: 'referral_share',
      amountCents: 3000,
      orderId: 'ord_rev_withdrawn',
    })
    await ctx.withTransaction((conn) =>
      ctx.reverseReferralOnOrderRejectedTx(conn, 'ord_rev_withdrawn')
    )
    const debtBuckets = await walletOf(withdrawnUser)
    expect(debtBuckets.availableCents).toBe(-3000)
    expect(debtBuckets.withdrawnCents).toBe(3000)
    expect(bucketSum(debtBuckets)).toBe(0)
    expect(await recordNet(withdrawnUser)).toBe(0)
    await expectRejected(
      ctx.walletService.applyWithdraw({
        userId: withdrawnUser,
        amountCents: 10000,
        idempotencyKey: 'withdraw:debt:blocked',
      }),
      400,
      '可提现余额不足'
    )
  })

  it('场景 3：等级 10→9 时当前等级下降但分成率不降，新订单仍按最高分成率快照', async () => {
    const inviterId = 'u_level'
    await insertUser(inviterId, '13900000005')
    await insertWallet(inviterId)
    await dbQuery(
      `INSERT INTO user_level
         (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
       VALUES (?, 'bronze', 'bronze', 300, 0)`,
      [inviterId]
    )
    for (let i = 1; i <= 10; i += 1) {
      const inviteeId = `u_level_invitee_${i}`
      await insertUser(inviteeId, `139000001${String(i).padStart(2, '0')}`)
      await insertRelation({
        id: `rel_level_${i}`,
        inviterId,
        inviteeId,
      })
      for (let j = 1; j <= 5; j += 1) {
        await insertOrder({
          id: `ord_level_${i}_${j}`,
          userId: inviteeId,
        })
      }
    }

    const up = await ctx.levelService.runLevelRecalc('level-up')
    expect(up.skipped).toBe(false)
    const [upLevel] = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM user_level WHERE userId = ?',
      [inviterId]
    )
    expect(upLevel).toMatchObject({
      currentLevelCode: 'gold',
      maxLevelCode: 'gold',
      commissionRateBps: 800,
      prepayBonusPoints: 10,
      inviteCount: 10,
      teamOrderCount: 50,
    })

    await insertOrder({
      id: 'ord_level_up_snapshot',
      userId: 'u_level_invitee_1',
    })
    await ctx.withTransaction((conn) =>
      ctx.settleReferralForOrderTx(conn, 'ord_level_up_snapshot')
    )
    const [upShare] = await dbQuery<{ amountCents: number | string; calcSnapshot: unknown }>(
      "SELECT amountCents, calcSnapshot FROM wallet_record WHERE orderId = ? AND type = 'referral_share'",
      ['ord_level_up_snapshot']
    )
    const upSnapshot =
      typeof upShare?.calcSnapshot === 'string'
        ? JSON.parse(upShare.calcSnapshot)
        : (upShare?.calcSnapshot as Record<string, unknown>)
    expect(Number(upShare?.amountCents)).toBe(800)
    expect(upSnapshot).toMatchObject({
      schemaVersion: 1,
      orderPriceCents: 10000,
      rateBps: 800,
      levelCode: 'gold',
      mode: 'live',
    })

    await dbQuery("UPDATE invite_relation SET status = 'invalid' WHERE id = 'rel_level_10'")
    const down = await ctx.levelService.runLevelRecalc('level-down')
    expect(down.skipped).toBe(false)
    const [downLevel] = await dbQuery<Record<string, unknown>>(
      'SELECT * FROM user_level WHERE userId = ?',
      [inviterId]
    )
    expect(downLevel).toMatchObject({
      currentLevelCode: 'silver',
      maxLevelCode: 'gold',
      commissionRateBps: 800,
      prepayBonusPoints: 5,
      inviteCount: 9,
      teamOrderCount: 46,
    })

    await insertOrder({
      id: 'ord_level_down_share',
      userId: 'u_level_invitee_2',
    })
    await ctx.withTransaction((conn) =>
      ctx.settleReferralForOrderTx(conn, 'ord_level_down_share')
    )
    const [downShare] = await dbQuery<{ amountCents: number | string; rateBps: number | string }>(
      "SELECT amountCents, rateBps FROM wallet_record WHERE orderId = ? AND type = 'referral_share'",
      ['ord_level_down_share']
    )
    expect(Number(downShare?.amountCents)).toBe(800)
    expect(Number(downShare?.rateBps)).toBe(800)
  })

  it('场景 5：自邀实名命中后关系失效，节点 1 奖励与流水均为零', async () => {
    const inviterId = 'u_self_inviter'
    const inviteeId = 'u_self_invitee'
    await insertUser(inviterId, '13900000006')
    await insertUser(inviteeId, '13900000007')
    await insertVerification(inviterId, ctx.hashIdCard(VALID_ID_CARD))
    await insertRelation({
      id: 'rel_self',
      inviterId,
      inviteeId,
      status: 'pending_verify',
      node1Status: 'pending',
      node2Status: 'waiting',
      observeStatus: 'pending',
    })

    await expectRejected(
      ctx.referralService.submitVerification(inviteeId, {
        realName: '张三',
        idCard: VALID_ID_CARD,
        ip: '10.0.0.8',
      }),
      409
    )

    const [relation] = await dbQuery<Record<string, unknown>>(
      'SELECT status, abnormalReason FROM invite_relation WHERE id = ?',
      ['rel_self']
    )
    expect(relation?.status).toBe('invalid')
    expect(String(relation?.abnormalReason)).toContain('自邀')
    const rewardRows = await dbQuery<{ total: number | string }>(
      "SELECT COUNT(*) AS total FROM wallet_record WHERE userId = ? AND type = 'invite_node1'",
      [inviterId]
    )
    expect(Number(rewardRows[0]?.total ?? 0)).toBe(0)
    const verificationRows = await dbQuery<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM user_verification WHERE userId = ?',
      [inviteeId]
    )
    expect(Number(verificationRows[0]?.total ?? 0)).toBe(0)
  })

  it('场景 6：历史订单无 v2 快照时按 productPrice 原值分成，金额不漂移', async () => {
    const inviterId = 'u_legacy'
    const inviteeId = 'u_legacy_invitee'
    await insertUser(inviterId, '13900000008')
    await insertUser(inviteeId, '13900000009')
    await insertWallet(inviterId)
    await dbQuery(
      `INSERT INTO user_level
         (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
       VALUES (?, 'bronze', 'bronze', 300, 0)`,
      [inviterId]
    )
    await insertRelation({ id: 'rel_legacy', inviterId, inviteeId })
    await insertOrder({
      id: 'ord_legacy',
      userId: inviteeId,
      productPrice: 199,
      productPriceCents: null,
    })

    await ctx.withTransaction((conn) => ctx.settleReferralForOrderTx(conn, 'ord_legacy'))

    const [record] = await dbQuery<{ amountCents: number | string; calcSnapshot: unknown }>(
      "SELECT amountCents, calcSnapshot FROM wallet_record WHERE orderId = ? AND type = 'referral_share'",
      ['ord_legacy']
    )
    const snapshot =
      typeof record?.calcSnapshot === 'string'
        ? JSON.parse(record.calcSnapshot)
        : (record?.calcSnapshot as Record<string, unknown>)
    expect(Number(record?.amountCents)).toBe(597)
    expect(snapshot).toMatchObject({
      orderPriceCents: 19900,
      rateBps: 300,
      mode: 'live',
    })
    expect((await walletOf(inviterId)).pendingCents).toBe(597)
  })

  it('场景 7：老账号携带邀请码登录不新增邀请关系', async () => {
    const inviterId = 'u_attr_inviter'
    const oldUserId = 'u_attr_old'
    await insertUser(inviterId, '13900000010')
    await insertUser(oldUserId, '13900000011')
    await dbQuery(
      `INSERT INTO invite_code (id, userId, code, status, createdAt)
       VALUES ('ic_attr', ?, '23456789', 'active', NOW())`,
      [inviterId]
    )
    const [before] = await dbQuery<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM invite_relation'
    )

    const result = await ctx.userService.smsLogin(
      '13900000011',
      '123456',
      undefined,
      { inviteCode: '23456789', ip: '10.0.0.9', userAgent: 'integration' }
    )

    expect(result.isNewUser).toBe(false)
    const [after] = await dbQuery<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM invite_relation'
    )
    expect(Number(after?.total ?? 0)).toBe(Number(before?.total ?? 0))
    const rows = await dbQuery('SELECT id FROM invite_relation WHERE inviteeId = ?', [oldUserId])
    expect(rows).toHaveLength(0)
  })

  it('场景 8：对账差异能下钻到订单，且取消流水不误报', async () => {
    const balancedUser = 'u_recon_ok'
    await insertUser(balancedUser, '13900000012')
    await insertWallet(balancedUser, { availableCents: 1000 })
    await insertRecord({
      id: 'wr_recon_ok',
      userId: balancedUser,
      type: 'invite_node1',
      amountCents: 1000,
      orderId: 'ord_recon_ok',
    })

    const badUser = 'u_recon_bad'
    await insertUser(badUser, '13900000013')
    await insertWallet(badUser, { availableCents: 9000 })
    await insertRecord({
      id: 'wr_recon_bad',
      userId: badUser,
      type: 'referral_share',
      amountCents: 10000,
      orderId: 'ord_recon_bad',
    })
    await insertRecord({
      id: 'wr_recon_canceled',
      userId: badUser,
      type: 'referral_share',
      amountCents: 5000,
      status: 'canceled',
      orderId: 'ord_recon_canceled',
    })

    const report = await ctx.walletService.getReconciliation(500)
    const mismatches = report.mismatches as Array<{
      userId: string
      netCents: number
      orderIds: string[]
    }>
    const bad = mismatches.find((row) => row.userId === badUser)
    expect(bad).toBeDefined()
    expect(bad?.netCents).toBe(10000)
    expect(bad?.orderIds).toContain('ord_recon_bad')
    expect(bad?.orderIds).not.toContain('ord_recon_canceled')
    expect(mismatches.some((row) => row.userId === balancedUser)).toBe(false)
  })

  it('场景 9：新用户携码注册只绑定一次，无效码静默失败，闭环邀请被拦截', async () => {
    const inviterId = 'u_bind_inviter'
    await insertUser(inviterId, '13900000015')
    await insertInviteCode('ic_bind', inviterId, '34567892')

    const created = await ctx.userService.smsLogin(
      '13900000016',
      '123456',
      undefined,
      { inviteCode: '34567892', ip: '10.0.0.10', userAgent: 'integration' }
    )
    expect(created.isNewUser).toBe(true)
    const newUserId = String(created.user.id)
    const relation = await relationOfInvitee(newUserId)
    expect(relation).toMatchObject({
      inviterId,
      inviteCode: '34567892',
      status: 'pending_verify',
      node1Status: 'pending',
      node2Status: 'waiting',
      observeStatus: 'pending',
      activatedAt: null,
    })
    const [boundCount] = await dbQuery<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM invite_relation WHERE inviteeId = ?',
      [newUserId]
    )
    expect(Number(boundCount?.total ?? 0)).toBe(1)

    const repeat = await ctx.userService.smsLogin(
      '13900000016',
      '123456',
      undefined,
      { inviteCode: '34567892', ip: '10.0.0.10', userAgent: 'integration' }
    )
    expect(repeat.isNewUser).toBe(false)
    const [repeatCount] = await dbQuery<{ total: number | string }>(
      'SELECT COUNT(*) AS total FROM invite_relation WHERE inviteeId = ?',
      [newUserId]
    )
    expect(Number(repeatCount?.total ?? 0)).toBe(1)

    const invalid = await ctx.userService.smsLogin(
      '13900000017',
      '123456',
      undefined,
      { inviteCode: '99999999', ip: '10.0.0.11', userAgent: 'integration' }
    )
    expect(invalid.isNewUser).toBe(true)
    expect(await relationOfInvitee(String(invalid.user.id))).toBeNull()

    process.env.REFERRAL_BIND_ENABLED = 'false'
    let disabled: Awaited<ReturnType<typeof ctx.userService.smsLogin>>
    try {
      disabled = await ctx.userService.smsLogin(
        '13900000018',
        '123456',
        undefined,
        { inviteCode: '34567892', ip: '10.0.0.12', userAgent: 'integration' }
      )
    } finally {
      process.env.REFERRAL_BIND_ENABLED = 'true'
    }
    expect(await relationOfInvitee(String(disabled.user.id))).toBeNull()

    await insertUser('u_bind_cycle_a', '13900000019')
    await insertUser('u_bind_cycle_b', '13900000020')
    await insertInviteCode('ic_bind_cycle_b', 'u_bind_cycle_b', '45678923')
    await insertRelation({
      id: 'rel_bind_cycle',
      inviterId: 'u_bind_cycle_a',
      inviteeId: 'u_bind_cycle_b',
    })
    const cycleBound = await ctx.withTransaction((conn) =>
      ctx.referralService.bindNewUserTx(conn, {
        userId: 'u_bind_cycle_a',
        inviteCode: '45678923',
      })
    )
    expect(cycleBound).toBe(false)
    expect(await relationOfInvitee('u_bind_cycle_a')).toBeNull()
  })

  it('场景 10：实名审核通过激活关系并只发一次节点 1 奖励', async () => {
    const inviterId = 'u_node1_inviter'
    const inviteeId = 'u_node1_invitee'
    await insertUser(inviterId, '13900000021')
    await insertUser(inviteeId, '13900000022')
    await insertInviteCode('ic_node1', inviterId, '56789012')

    const bound = await ctx.withTransaction((conn) =>
      ctx.referralService.bindNewUserTx(conn, {
        userId: inviteeId,
        inviteCode: '56789012',
      })
    )
    expect(bound).toBe(true)
    expect((await relationOfInvitee(inviteeId))?.status).toBe('pending_verify')

    await ctx.referralService.submitVerification(inviteeId, {
      realName: '李四',
      idCard: '110105194912310038',
      ip: '10.0.0.13',
    })
    const [verification] = await dbQuery<{ id: string }>(
      'SELECT id FROM user_verification WHERE userId = ?',
      [inviteeId]
    )
    const reviewed = await ctx.referralService.reviewVerification({
      verificationId: verification.id,
      action: 'approve',
      adminId: 'admin_node1',
    })
    expect(reviewed).toMatchObject({
      status: 'approved',
      alreadyReviewed: false,
      node1Granted: true,
      node1RewardCents: 3000,
    })

    const relation = await relationOfInvitee(inviteeId)
    expect(relation).toMatchObject({
      status: 'active',
      node1Status: 'passed',
      node1RewardCents: 3000,
    })
    expect(relation?.activatedAt).not.toBeNull()
    expect(await walletOf(inviterId)).toMatchObject({
      availableCents: 3000,
      pendingCents: 0,
    })
    const node1Records = await recordsOf(inviterId, 'invite_node1')
    expect(node1Records).toHaveLength(1)
    expect(node1Records[0]).toMatchObject({
      amountCents: 3000,
      status: 'available',
      idempotencyKey: `node1:${String(relation?.id)}`,
    })

    const repeated = await ctx.referralService.reviewVerification({
      verificationId: verification.id,
      action: 'approve',
      adminId: 'admin_node1',
    })
    expect(repeated).toMatchObject({
      alreadyReviewed: true,
      node1Granted: false,
      node1RewardCents: 0,
    })
    expect(await recordsOf(inviterId, 'invite_node1')).toHaveLength(1)
    expect((await walletOf(inviterId)).availableCents).toBe(3000)
  })

  it('场景 11：节点 1 关闭时只激活不发奖，重新审核可补发且仍只发一次', async () => {
    const inviterId = 'u_node1_off_inviter'
    const inviteeId = 'u_node1_off_invitee'
    await insertUser(inviterId, '13900000023')
    await insertUser(inviteeId, '13900000024')
    await insertInviteCode('ic_node1_off', inviterId, '67890123')
    const bound = await ctx.withTransaction((conn) =>
      ctx.referralService.bindNewUserTx(conn, {
        userId: inviteeId,
        inviteCode: '67890123',
      })
    )
    expect(bound).toBe(true)

    await ctx.referralService.submitVerification(inviteeId, {
      realName: '王五',
      idCard: '110105194912310046',
      ip: '10.0.0.14',
    })
    const [verification] = await dbQuery<{ id: string }>(
      'SELECT id FROM user_verification WHERE userId = ?',
      [inviteeId]
    )

    process.env.REFERRAL_NODE1_ENABLED = 'false'
    let disabledReview: Awaited<ReturnType<typeof ctx.referralService.reviewVerification>>
    try {
      disabledReview = await ctx.referralService.reviewVerification({
        verificationId: verification.id,
        action: 'approve',
        adminId: 'admin_node1_off',
      })
    } finally {
      process.env.REFERRAL_NODE1_ENABLED = 'true'
    }
    expect(disabledReview).toMatchObject({
      status: 'approved',
      node1Granted: false,
      node1RewardCents: 0,
    })
    const pausedRelation = await relationOfInvitee(inviteeId)
    expect(pausedRelation).toMatchObject({ status: 'active', node1Status: 'pending' })
    expect(pausedRelation?.activatedAt).not.toBeNull()
    expect(await recordsOf(inviterId, 'invite_node1')).toHaveLength(0)

    const toppedUp = await ctx.referralService.reviewVerification({
      verificationId: verification.id,
      action: 'approve',
      adminId: 'admin_node1_on',
    })
    expect(toppedUp).toMatchObject({
      alreadyReviewed: true,
      node1Granted: true,
      node1RewardCents: 3000,
    })
    expect((await walletOf(inviterId)).availableCents).toBe(3000)
    expect(await recordsOf(inviterId, 'invite_node1')).toHaveLength(1)
  })

  it(
    '场景 12：节点 2 仅统计激活后固定窗口内的结算单，且只发一次、过期收口',
    async () => {
      const qualifiedInviter = 'u_node2_ok_inviter'
      const qualifiedInvitee = 'u_node2_ok_invitee'
      await insertUser(qualifiedInviter, '13900000025')
      await insertUser(qualifiedInvitee, '13900000026')
      await insertWallet(qualifiedInviter)
      await dbQuery(
        `INSERT INTO user_level
           (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
         VALUES (?, 'bronze', 'bronze', 300, 0)`,
        [qualifiedInviter]
      )
      await insertRelation({
        id: 'rel_node2_ok',
        inviterId: qualifiedInviter,
        inviteeId: qualifiedInvitee,
        node2Status: 'waiting',
        boundAt: daysAgo(30),
        activatedAt: daysAgo(30),
      })
      await insertOrder({
        id: 'ord_node2_ok_1',
        userId: qualifiedInvitee,
        settledAt: daysAgo(25),
      })
      await insertOrder({
        id: 'ord_node2_ok_2',
        userId: qualifiedInvitee,
        settledAt: daysAgo(20),
      })
      await insertOrder({ id: 'ord_node2_ok_3', userId: qualifiedInvitee })
      await ctx.withTransaction((conn) =>
        ctx.settleReferralForOrderTx(conn, 'ord_node2_ok_3')
      )

      const grantedRelation = await relationOfInvitee(qualifiedInvitee)
      expect(grantedRelation).toMatchObject({
        node2Status: 'granted',
        node2RewardCents: 10000,
        node2TriggerOrderId: 'ord_node2_ok_3',
      })
      expect((await walletOf(qualifiedInviter)).pendingCents).toBe(10300)
      const node2Records = await recordsOf(qualifiedInviter, 'invite_node2')
      expect(node2Records).toHaveLength(1)
      expect(node2Records[0]).toMatchObject({
        amountCents: 10000,
        status: 'pending',
        isShadow: 0,
        idempotencyKey: 'node2:rel_node2_ok',
      })

      await ctx.withTransaction((conn) =>
        ctx.settleReferralForOrderTx(conn, 'ord_node2_ok_3')
      )
      expect(await recordsOf(qualifiedInviter, 'invite_node2')).toHaveLength(1)
      expect((await walletOf(qualifiedInviter)).pendingCents).toBe(10300)

      const lateInviter = 'u_node2_late_inviter'
      const lateInvitee = 'u_node2_late_invitee'
      await insertUser(lateInviter, '13900000027')
      await insertUser(lateInvitee, '13900000028')
      await dbQuery(
        `INSERT INTO user_level
           (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
         VALUES (?, 'bronze', 'bronze', 300, 0)`,
        [lateInviter]
      )
      await insertRelation({
        id: 'rel_node2_late',
        inviterId: lateInviter,
        inviteeId: lateInvitee,
        node2Status: 'waiting',
        boundAt: daysAgo(200),
        activatedAt: daysAgo(200),
      })
      await insertOrder({
        id: 'ord_node2_late_in',
        userId: lateInvitee,
        settledAt: daysAgo(190),
      })
      await insertOrder({
        id: 'ord_node2_late_before',
        userId: lateInvitee,
        settledAt: daysAgo(210),
      })
      await insertOrder({
        id: 'ord_node2_late_after',
        userId: lateInvitee,
        settledAt: daysAgo(10),
      })
      await ctx.withTransaction((conn) =>
        ctx.settleReferralForOrderTx(conn, 'ord_node2_late_after')
      )
      expect(await recordsOf(lateInviter, 'invite_node2')).toHaveLength(0)
      expect((await relationOfInvitee(lateInvitee))?.node2Status).toBe('waiting')
      expect((await walletOf(lateInviter)).pendingCents).toBe(300)

      const unactivatedInviter = 'u_node2_unactivated_inviter'
      const unactivatedInvitee = 'u_node2_unactivated_invitee'
      await insertUser(unactivatedInviter, '13900000029')
      await insertUser(unactivatedInvitee, '13900000030')
      await dbQuery(
        `INSERT INTO user_level
           (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
         VALUES (?, 'bronze', 'bronze', 300, 0)`,
        [unactivatedInviter]
      )
      await insertRelation({
        id: 'rel_node2_unactivated',
        inviterId: unactivatedInviter,
        inviteeId: unactivatedInvitee,
        node2Status: 'waiting',
        boundAt: daysAgo(200),
        activatedAt: null,
      })
      for (let i = 1; i <= 3; i += 1) {
        await insertOrder({
          id: `ord_node2_unactivated_${i}`,
          userId: unactivatedInvitee,
          settledAt: daysAgo(100),
        })
      }
      await insertOrder({ id: 'ord_node2_unactivated_4', userId: unactivatedInvitee })
      await ctx.withTransaction((conn) =>
        ctx.settleReferralForOrderTx(conn, 'ord_node2_unactivated_4')
      )
      expect(await recordsOf(unactivatedInviter, 'invite_node2')).toHaveLength(0)
      expect((await relationOfInvitee(unactivatedInvitee))?.node2Status).toBe('waiting')
      expect((await walletOf(unactivatedInviter)).pendingCents).toBe(300)

      const expiry = await ctx.walletService.runNode2Expiry(dateKey(0))
      expect(expiry.skipped).toBe(false)
      expect(Number(expiry.stats.expired)).toBeGreaterThanOrEqual(2)
      expect((await relationOfInvitee(lateInvitee))?.node2Status).toBe('expired')
      expect((await relationOfInvitee(unactivatedInvitee))?.node2Status).toBe('expired')
      expect((await relationOfInvitee(qualifiedInvitee))?.node2Status).toBe('granted')
    },
    20_000
  )

  it('场景 13：影子模式只写影子流水，不动余额也不推进节点 2', async () => {
    const inviterId = 'u_shadow_mode_inviter'
    const inviteeId = 'u_shadow_mode_invitee'
    await insertUser(inviterId, '13900000031')
    await insertUser(inviteeId, '13900000032')
    await insertWallet(inviterId)
    await dbQuery(
      `INSERT INTO user_level
         (userId, currentLevelCode, maxLevelCode, commissionRateBps, prepayBonusPoints)
       VALUES (?, 'bronze', 'bronze', 300, 0)`,
      [inviterId]
    )
    await insertRelation({
      id: 'rel_shadow_mode',
      inviterId,
      inviteeId,
      node2Status: 'waiting',
      boundAt: daysAgo(10),
      activatedAt: daysAgo(10),
    })
    await insertOrder({
      id: 'ord_shadow_mode_1',
      userId: inviteeId,
      settledAt: daysAgo(8),
    })
    await insertOrder({
      id: 'ord_shadow_mode_2',
      userId: inviteeId,
      settledAt: daysAgo(6),
    })
    await insertOrder({ id: 'ord_shadow_mode_3', userId: inviteeId })

    process.env.REFERRAL_SHARE_MODE = 'shadow'
    try {
      await ctx.withTransaction((conn) =>
        ctx.settleReferralForOrderTx(conn, 'ord_shadow_mode_3')
      )
    } finally {
      process.env.REFERRAL_SHARE_MODE = 'live'
    }

    const shadowShares = await recordsOf(inviterId, 'referral_share', true)
    expect(shadowShares).toHaveLength(1)
    expect(shadowShares[0]).toMatchObject({
      status: 'pending',
      amountCents: 300,
      orderId: 'ord_shadow_mode_3',
      idempotencyKey: 'shadow:share:ord_shadow_mode_3',
    })
    const shadowNode2 = await recordsOf(inviterId, 'invite_node2', true)
    expect(shadowNode2).toHaveLength(1)
    expect(shadowNode2[0]).toMatchObject({
      status: 'pending',
      amountCents: 10000,
      idempotencyKey: 'shadow:node2:rel_shadow_mode',
    })
    expect(await walletOf(inviterId)).toEqual({
      availableCents: 0,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })
    expect(await recordNet(inviterId)).toBe(0)
    expect((await relationOfInvitee(inviteeId))?.node2Status).toBe('waiting')

    await dbQuery("UPDATE orders SET status = 'rejected' WHERE id = 'ord_shadow_mode_3'")
    await ctx.withTransaction((conn) =>
      ctx.reverseReferralOnOrderRejectedTx(conn, 'ord_shadow_mode_3')
    )
    const [reversedShadow] = await dbQuery<{ status: string }>(
      'SELECT status FROM wallet_record WHERE orderId = ? AND isShadow = 1 AND type = ?',
      ['ord_shadow_mode_3', 'referral_share']
    )
    expect(reversedShadow?.status).toBe('canceled')
    expect(await walletOf(inviterId)).toEqual({
      availableCents: 0,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })
  })

  it('场景 14：待结算流水日结转可用，驳回单入账前作废，影子流水不入账', async () => {
    const userId = 'u_settle_user'
    await insertUser(userId, '13900000033')
    await insertWallet(userId, { pendingCents: 600 })
    await insertOrder({
      id: 'ord_settle_ok',
      userId: 'invitee_settle_ok',
      settledAt: daysAgo(1),
    })
    await insertOrder({
      id: 'ord_settle_rejected',
      userId: 'invitee_settle_rejected',
      status: 'rejected',
    })
    await insertRecord({
      id: 'wr_settle_ok',
      userId,
      type: 'referral_share',
      amountCents: 400,
      status: 'pending',
      orderId: 'ord_settle_ok',
      settleDate: daysAgo(1).slice(0, 10),
    })
    await insertRecord({
      id: 'wr_settle_rejected',
      userId,
      type: 'referral_share',
      amountCents: 200,
      status: 'pending',
      orderId: 'ord_settle_rejected',
      settleDate: daysAgo(1).slice(0, 10),
    })

    const settled = await ctx.walletService.runWalletSettle(dateKey(1))
    expect(settled.skipped).toBe(false)
    expect(Number(settled.stats.settled)).toBeGreaterThanOrEqual(1)
    expect(Number(settled.stats.canceled)).toBeGreaterThanOrEqual(1)
    expect(await walletOf(userId)).toEqual({
      availableCents: 400,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })
    const [okRecord] = await dbQuery<{ status: string }>(
      'SELECT status FROM wallet_record WHERE id = ?',
      ['wr_settle_ok']
    )
    const [rejectedRecord] = await dbQuery<{ status: string }>(
      'SELECT status FROM wallet_record WHERE id = ?',
      ['wr_settle_rejected']
    )
    expect(okRecord?.status).toBe('available')
    expect(rejectedRecord?.status).toBe('canceled')
    expect(await recordNet(userId)).toBe(400)

    const [shadowStillPending] = await dbQuery<{ status: string }>(
      "SELECT status FROM wallet_record WHERE idempotencyKey = 'shadow:node2:rel_shadow_mode'"
    )
    expect(shadowStillPending?.status).toBe('pending')
    expect(await walletOf('u_shadow_mode_inviter')).toEqual({
      availableCents: 0,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })

    const repeated = await ctx.walletService.runWalletSettle(dateKey(1))
    expect(repeated.skipped).toBe(true)
    expect(await walletOf(userId)).toEqual({
      availableCents: 400,
      pendingCents: 0,
      frozenCents: 0,
      withdrawnCents: 0,
    })
  })

  it(
    '场景 15：提现资格校验、审核批次打款与驳回/失败退款全链路',
    async () => {
      const minUser = 'u_wd_min'
      await insertUser(minUser, '13900000035')
      await insertVerification(minUser, ctx.hashIdCard('110105194912310054'))
      await insertCustomer(minUser)
      await insertWallet(minUser, { availableCents: 20000 })
      await expectRejected(
        ctx.walletService.applyWithdraw({
          userId: minUser,
          amountCents: 5000,
          idempotencyKey: 'it:withdraw:min:0001',
        }),
        400,
        '不能低于'
      )

      const noVerifyUser = 'u_wd_no_verify'
      await insertUser(noVerifyUser, '13900000036')
      await insertWallet(noVerifyUser, { availableCents: 20000 })
      await expectRejected(
        ctx.walletService.applyWithdraw({
          userId: noVerifyUser,
          amountCents: 10000,
          idempotencyKey: 'it:withdraw:noverify:0001',
        }),
        400,
        '实名认证'
      )

      const noCustomerUser = 'u_wd_no_customer'
      await insertUser(noCustomerUser, '13900000037')
      await insertVerification(noCustomerUser, ctx.hashIdCard('110105194912310062'))
      await insertWallet(noCustomerUser, { availableCents: 20000 })
      await expectRejected(
        ctx.walletService.applyWithdraw({
          userId: noCustomerUser,
          amountCents: 10000,
          idempotencyKey: 'it:withdraw:nocustomer:0001',
        }),
        400,
        '收款信息'
      )

      const userId = 'u_wd_main'
      await insertUser(userId, '13900000038')
      await insertVerification(userId, ctx.hashIdCard('110105194912310071'))
      await insertCustomer(userId)
      await insertWallet(userId, { availableCents: 20000 })
      await insertRecord({
        id: 'wr_wd_seed',
        userId,
        type: 'invite_node1',
        amountCents: 20000,
      })

      process.env.REFERRAL_WITHDRAW_ENABLED = 'false'
      try {
        await expectRejected(
          ctx.walletService.applyWithdraw({
            userId,
            amountCents: 10000,
            idempotencyKey: 'it:withdraw:off:0001',
          }),
          400,
          '暂未开放'
        )
      } finally {
        process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
      }

      const applied = (await ctx.walletService.applyWithdraw({
        userId,
        amountCents: 10000,
        idempotencyKey: 'it:withdraw:main:0001',
      })) as { id: string; status: string; amountCents: number }
      expect(applied).toMatchObject({ status: 'applied', amountCents: 10000 })
      expect(await walletOf(userId)).toEqual({
        availableCents: 10000,
        pendingCents: 0,
        frozenCents: 10000,
        withdrawnCents: 0,
      })
      const duplicated = (await ctx.walletService.applyWithdraw({
        userId,
        amountCents: 10000,
        idempotencyKey: 'it:withdraw:main:0001',
      })) as { id: string }
      expect(duplicated.id).toBe(applied.id)
      expect((await walletOf(userId)).frozenCents).toBe(10000)

      const approved = await ctx.walletService.approveWithdraw(applied.id, 'admin_wd')
      expect(approved.status).toBe('approved')
      const approvedAgain = await ctx.walletService.approveWithdraw(applied.id, 'admin_wd')
      expect(approvedAgain.status).toBe('approved')
      await expectRejected(
        ctx.walletService.markWithdrawPaid(applied.id, 'admin_wd', ''),
        400,
        '凭证'
      )

      const batchResult = (await ctx.walletService.createWithdrawBatch(
        '2026-11-25',
        'admin_wd'
      )) as {
        created: boolean
        batch: { id: string; batchNo: string } | null
        attached: number
      }
      expect(batchResult.created).toBe(true)
      expect(batchResult.batch).not.toBeNull()
      expect(batchResult.attached).toBeGreaterThanOrEqual(1)
      const batchDetail = (await ctx.walletService.getWithdrawBatch(
        batchResult.batch!.id
      )) as { batch: { id: string }; items: Array<{ id: string; batchId: string }> }
      expect(batchDetail.items.some((item) => item.id === applied.id)).toBe(true)
      expect(batchDetail.items.find((item) => item.id === applied.id)?.batchId).toBe(
        batchResult.batch!.id
      )

      const paid = await ctx.walletService.markWithdrawPaid(
        applied.id,
        'admin_wd',
        'https://voucher.example/1.png'
      )
      expect(paid.status).toBe('paid')
      expect(await walletOf(userId)).toEqual({
        availableCents: 10000,
        pendingCents: 0,
        frozenCents: 0,
        withdrawnCents: 10000,
      })
      const paidAgain = await ctx.walletService.markWithdrawPaid(
        applied.id,
        'admin_wd',
        'https://voucher.example/1.png'
      )
      expect(paidAgain.status).toBe('paid')
      expect((await walletOf(userId)).withdrawnCents).toBe(10000)

      const rejectedApply = (await ctx.walletService.applyWithdraw({
        userId,
        amountCents: 10000,
        idempotencyKey: 'it:withdraw:main:0002',
      })) as { id: string }
      const canceled = await ctx.walletService.rejectWithdraw(
        rejectedApply.id,
        'admin_wd',
        '收款账号有误'
      )
      expect(canceled.status).toBe('canceled')
      expect(await walletOf(userId)).toEqual({
        availableCents: 10000,
        pendingCents: 0,
        frozenCents: 0,
        withdrawnCents: 10000,
      })

      const failedApply = (await ctx.walletService.applyWithdraw({
        userId,
        amountCents: 10000,
        idempotencyKey: 'it:withdraw:main:0003',
      })) as { id: string }
      await ctx.walletService.approveWithdraw(failedApply.id, 'admin_wd')
      const failed = await ctx.walletService.markWithdrawFailed(
        failedApply.id,
        'admin_wd',
        '支付宝打款失败'
      )
      expect(failed.status).toBe('failed')
      expect(await walletOf(userId)).toEqual({
        availableCents: 10000,
        pendingCents: 0,
        frozenCents: 0,
        withdrawnCents: 10000,
      })
      expect(bucketSum(await walletOf(userId))).toBe(20000)
      expect(await recordNet(userId)).toBe(20000)
    },
    20_000
  )

  it(
    '场景 16：预付加点开关切换真实下单，v1/v2 快照取值与封顶符合规则',
    async () => {
      const userId = 'u_prepay_main'
      await insertUser(userId, '13900000041')
      await insertProduct({ id: 'prod_prepay_50', prepayRatio: 50 })

      const create = async (productId: string, name: string, phone: string) =>
        ctx.orderService.createOrder({
          productId,
          userId,
          userName: name,
          userPhone: phone,
        })

      process.env.REFERRAL_PREPAY_BONUS_ENABLED = 'false'
      try {
        const v1Order = await create('prod_prepay_50', '预付甲', '13900000042')
        const v1 = await snapshotOfOrder(v1Order.order.id)
        expect(v1).not.toBeNull()
        expect(Number(v1?.prepayRatio)).toBe(50)
        expect(Number(v1?.prepayAmountCents)).toBe(5000)
        expect(Number(v1?.tailAmountCents)).toBe(5000)
        expect(Number(v1?.basePrepayRatio)).toBe(50)
        expect(Number(v1?.levelBonusPoints)).toBe(0)
        expect(String(v1?.levelCodeSnapshot ?? '')).toBe('')
        expect(Number(v1?.prepayFrozenSnapshot)).toBe(0)
        expect(parseJson(v1?.calcFactors).schemaVersion).toBe(1)
      } finally {
        process.env.REFERRAL_PREPAY_BONUS_ENABLED = 'true'
      }

      await insertUserLevel({
        userId,
        levelCode: 'gold',
        commissionRateBps: 800,
        prepayBonusPoints: 10,
      })
      const v2Order = await create('prod_prepay_50', '预付乙', '13900000043')
      const v2 = await snapshotOfOrder(v2Order.order.id)
      expect(Number(v2?.prepayRatio)).toBe(60)
      expect(Number(v2?.prepayAmountCents)).toBe(6000)
      expect(Number(v2?.tailAmountCents)).toBe(4000)
      expect(Number(v2?.basePrepayRatio)).toBe(50)
      expect(Number(v2?.levelBonusPoints)).toBe(10)
      expect(String(v2?.levelCodeSnapshot)).toBe('gold')
      expect(Number(v2?.prepayFrozenSnapshot)).toBe(0)
      const v2Factors = parseJson(v2?.calcFactors)
      expect(v2Factors.schemaVersion).toBe(2)
      expect(v2Factors.levelBonusConfiguredPoints).toBe(10)
      expect(v2Factors.levelBonusAppliedPoints).toBe(10)
      expect(v2Factors.capApplied).toBe(false)

      await updateUserLevel(userId, { prepayFrozen: true })
      const frozenOrder = await create('prod_prepay_50', '预付丙', '13900000044')
      const frozen = await snapshotOfOrder(frozenOrder.order.id)
      expect(Number(frozen?.prepayRatio)).toBe(50)
      expect(Number(frozen?.prepayAmountCents)).toBe(5000)
      expect(Number(frozen?.levelBonusPoints)).toBe(0)
      expect(Number(frozen?.prepayFrozenSnapshot)).toBe(1)
      const frozenFactors = parseJson(frozen?.calcFactors)
      expect(frozenFactors.levelBonusConfiguredPoints).toBe(10)
      expect(frozenFactors.levelBonusAppliedPoints).toBe(0)

      await updateUserLevel(userId, { prepayFrozen: false, prepayBonusPoints: 40 })
      const capOrder = await create('prod_prepay_50', '预付丁', '13900000045')
      const cap = await snapshotOfOrder(capOrder.order.id)
      expect(Number(cap?.prepayRatio)).toBe(85)
      expect(Number(cap?.prepayAmountCents)).toBe(8500)
      expect(Number(cap?.levelBonusPoints)).toBe(35)
      const capFactors = parseJson(cap?.calcFactors)
      expect(capFactors.capApplied).toBe(true)
      expect(capFactors.prepayCapPercent).toBe(85)

      await insertProduct({ id: 'prod_prepay_null', prepayRatio: null })
      const nullOrder = await create('prod_prepay_null', '预付戊', '13900000046')
      const nullBase = await snapshotOfOrder(nullOrder.order.id)
      expect(nullBase?.prepayRatio).toBeNull()
      expect(Number(nullBase?.prepayAmountCents)).toBe(0)
      expect(Number(nullBase?.tailAmountCents)).toBe(10000)
      expect(Number(nullBase?.levelBonusPoints)).toBe(0)
      expect(parseJson(nullBase?.calcFactors).levelBonusAppliedPoints).toBe(0)

      await insertProduct({ id: 'prod_prepay_legacy', prepayRatio: 90 })
      const legacyOrder = await create('prod_prepay_legacy', '预付己', '13900000047')
      const legacy = await snapshotOfOrder(legacyOrder.order.id)
      expect(Number(legacy?.prepayRatio)).toBe(90)
      expect(Number(legacy?.prepayAmountCents)).toBe(9000)
      expect(Number(legacy?.levelBonusPoints)).toBe(0)
      const legacyFactors = parseJson(legacy?.calcFactors)
      expect(legacyFactors.legacyAboveCap).toBe(true)
      expect(legacyFactors.capApplied).toBe(false)
    },
    30_000
  )

  it(
    '场景 17：观察期、事件清理、风控、批次门禁与对账任务在真实库生效',
    async () => {
      const observeInviter = 'u_obs_inviter'
      const observePass = 'u_obs_pass'
      const observeSus = 'u_obs_suspicious'
      await insertUser(observeInviter, '13900000048')
      await insertUser(observePass, '13900000049')
      await insertUser(observeSus, '13900000050')
      await insertRelation({
        id: 'ir_obs_pass',
        inviterId: observeInviter,
        inviteeId: observePass,
        status: 'active',
        observeStatus: 'pending',
        boundAt: daysAgo(10),
      })
      await insertRelation({
        id: 'ir_obs_sus',
        inviterId: observeInviter,
        inviteeId: observeSus,
        status: 'active',
        observeStatus: 'pending',
        boundAt: daysAgo(10),
      })
      await insertOrder({
        id: 'ord_obs_pass',
        userId: observePass,
        status: 'approved',
        createdAt: daysAgo(5),
      })

      const firstObserve = (await ctx.referralService.runObserveCheck(
        'it-observe-check-1'
      )) as { skipped: boolean; stats: Record<string, number> }
      expect(firstObserve.skipped).toBe(false)
      expect(firstObserve.stats.passed).toBeGreaterThanOrEqual(1)
      expect(firstObserve.stats.suspicious).toBeGreaterThanOrEqual(1)
      const [passRow] = await dbQuery<{ observeStatus: string }>(
        'SELECT observeStatus FROM invite_relation WHERE id = ?',
        ['ir_obs_pass']
      )
      const [susRow] = await dbQuery<{ observeStatus: string }>(
        'SELECT observeStatus FROM invite_relation WHERE id = ?',
        ['ir_obs_sus']
      )
      expect(passRow?.observeStatus).toBe('passed')
      expect(susRow?.observeStatus).toBe('suspicious')

      await insertOrder({
        id: 'ord_obs_sus_recover',
        userId: observeSus,
        status: 'approved',
      })
      const secondObserve = (await ctx.referralService.runObserveCheck(
        'it-observe-check-2'
      )) as { skipped: boolean; stats: Record<string, number> }
      expect(secondObserve.skipped).toBe(false)
      expect(secondObserve.stats.recovered).toBeGreaterThanOrEqual(1)
      const [recoveredRow] = await dbQuery<{ observeStatus: string }>(
        'SELECT observeStatus FROM invite_relation WHERE id = ?',
        ['ir_obs_sus']
      )
      expect(recoveredRow?.observeStatus).toBe('passed')

      const cleanupInviter = 'u_cleanup_inviter'
      await insertUser(cleanupInviter, '13900000051')
      await insertInviteEvent({
        id: 'ie_cleanup_old_click',
        inviterId: cleanupInviter,
        eventType: 'click',
        createdAt: daysAgo(100),
      })
      await insertInviteEvent({
        id: 'ie_cleanup_recent_click',
        inviterId: cleanupInviter,
        eventType: 'click',
        createdAt: daysAgo(1),
      })
      await insertInviteEvent({
        id: 'ie_cleanup_old_view',
        inviterId: cleanupInviter,
        eventType: 'view',
        createdAt: daysAgo(100),
      })
      const cleanup = (await ctx.referralService.runInviteEventCleanup(
        'it-cleanup-1'
      )) as { skipped: boolean; stats: Record<string, number> }
      expect(cleanup.skipped).toBe(false)
      expect(cleanup.stats.deleted).toBeGreaterThanOrEqual(1)
      const oldClick = await dbQuery('SELECT id FROM invite_event WHERE id = ?', [
        'ie_cleanup_old_click',
      ])
      const recentClick = await dbQuery('SELECT id FROM invite_event WHERE id = ?', [
        'ie_cleanup_recent_click',
      ])
      const oldView = await dbQuery('SELECT id FROM invite_event WHERE id = ?', [
        'ie_cleanup_old_view',
      ])
      expect(oldClick).toHaveLength(0)
      expect(recentClick).toHaveLength(1)
      expect(oldView).toHaveLength(1)

      const fraudInviter = 'u_fraud_inviter'
      const fraudInvitee = 'u_fraud_invitee'
      await insertUser(fraudInviter, '13900000052')
      await insertUser(fraudInvitee, '13900000053')
      await insertUserLevel({ userId: fraudInviter, levelCode: 'bronze' })
      await insertRelation({
        id: 'ir_fraud',
        inviterId: fraudInviter,
        inviteeId: fraudInvitee,
        status: 'active',
        observeStatus: 'passed',
        boundAt: daysAgo(30),
        activatedAt: daysAgo(30),
      })
      for (let index = 1; index <= 21; index += 1) {
        await insertOrder({
          id: `ord_fraud_rejected_${index}`,
          userId: fraudInvitee,
          status: 'rejected',
          createdAt: daysAgo(5),
        })
      }
      await insertOrder({
        id: 'ord_fraud_settled',
        userId: fraudInvitee,
        status: 'settled',
        createdAt: daysAgo(5),
      })
      const freeze = (await ctx.levelService.runFraudCheck(
        'it-fraud-freeze-1'
      )) as { skipped: boolean; stats: Record<string, number> }
      expect(freeze.skipped).toBe(false)
      expect(freeze.stats.frozen).toBeGreaterThanOrEqual(1)
      const [frozenLevel] = await dbQuery<{ prepayFrozen: number; frozenReason: string }>(
        'SELECT prepayFrozen, frozenReason FROM user_level WHERE userId = ?',
        [fraudInviter]
      )
      expect(Number(frozenLevel?.prepayFrozen)).toBe(1)
      expect(String(frozenLevel?.frozenReason ?? '')).toContain('合格率')

      await dbQuery(
        "UPDATE orders SET status = 'approved', settledAt = NULL, updatedAt = NOW() WHERE userId = ? AND status = 'rejected'",
        [fraudInvitee]
      )
      const unfreeze = (await ctx.levelService.runFraudCheck(
        'it-fraud-unfreeze-2'
      )) as { skipped: boolean; stats: Record<string, number> }
      expect(unfreeze.skipped).toBe(false)
      expect(unfreeze.stats.unfrozen).toBeGreaterThanOrEqual(1)
      const [unfrozenLevel] = await dbQuery<{ prepayFrozen: number }>(
        'SELECT prepayFrozen FROM user_level WHERE userId = ?',
        [fraudInviter]
      )
      expect(Number(unfrozenLevel?.prepayFrozen)).toBe(0)

      process.env.REFERRAL_LEVEL_ENABLED = 'false'
      try {
        const fraudOff = (await ctx.levelService.runFraudCheck(
          'it-fraud-off'
        )) as { skipped: boolean; stats: Record<string, unknown> }
        const recalcOff = (await ctx.levelService.runLevelRecalc(
          'it-level-off'
        )) as { skipped: boolean; stats: Record<string, unknown> }
        expect(fraudOff).toMatchObject({ skipped: true, stats: { disabled: true } })
        expect(recalcOff).toMatchObject({ skipped: true, stats: { disabled: true } })
      } finally {
        process.env.REFERRAL_LEVEL_ENABLED = 'true'
      }

      process.env.REFERRAL_WITHDRAW_ENABLED = 'false'
      try {
        const batchOff = (await ctx.walletService.runWithdrawBatchGenerate(
          '2026-12-10'
        )) as { skipped: boolean; stats: Record<string, unknown> }
        expect(batchOff).toMatchObject({ skipped: true, stats: { disabled: true } })
      } finally {
        process.env.REFERRAL_WITHDRAW_ENABLED = 'true'
      }
      const notBatchDay = (await ctx.walletService.runWithdrawBatchGenerate(
        '2026-11-24'
      )) as { skipped: boolean; stats: Record<string, unknown> }
      expect(notBatchDay.skipped).toBe(true)
      expect(notBatchDay.stats.reason).toBe('NOT_BATCH_DAY')
      const noApplies = (await ctx.walletService.runWithdrawBatchGenerate(
        '2026-12-10'
      )) as { skipped: boolean; stats: Record<string, unknown> }
      expect(noApplies.skipped).toBe(true)
      expect(noApplies.stats.reason).toBe('NO_APPLIES')

      const batchUser = 'u_batch_main'
      await insertUser(batchUser, '13900000054')
      await insertVerification(batchUser, ctx.hashIdCard('110105194912310089'))
      await insertCustomer(batchUser)
      await insertWallet(batchUser, { availableCents: 20000 })
      await insertRecord({
        id: 'wr_batch_seed',
        userId: batchUser,
        type: 'invite_node1',
        amountCents: 20000,
      })
      const batchApply = (await ctx.walletService.applyWithdraw({
        userId: batchUser,
        amountCents: 10000,
        idempotencyKey: 'it:batch:main:0001',
      })) as { id: string }
      await ctx.walletService.approveWithdraw(batchApply.id, 'admin_batch')
      const batchGenerated = (await ctx.walletService.runWithdrawBatchGenerate(
        '2026-12-10'
      )) as { skipped: boolean; stats: Record<string, unknown> }
      expect(batchGenerated.skipped).toBe(false)
      expect(batchGenerated.stats.created).toBe(true)
      expect(Number(batchGenerated.stats.attached)).toBeGreaterThanOrEqual(1)
      const repeatBatch = (await ctx.walletService.runWithdrawBatchGenerate(
        '2026-12-10'
      )) as { skipped: boolean }
      expect(repeatBatch.skipped).toBe(true)
      const [batchApplyRow] = await dbQuery<{ batchId: string }>(
        'SELECT batchId FROM withdraw_apply WHERE id = ?',
        [batchApply.id]
      )
      expect(batchApplyRow?.batchId).toBeTruthy()
      const [batchRow] = await dbQuery<{ batchNo: string }>(
        'SELECT batchNo FROM withdraw_batch WHERE id = ?',
        [batchApplyRow!.batchId]
      )
      expect(batchRow?.batchNo).toBe('WB20261210')

      const reconcile = (await ctx.walletService.runReconcile(
        'it-reconcile-1'
      )) as {
        skipped: boolean
        stats: {
          mismatchCount: number
          mismatches: Array<{ userId: string; orderIds: string[] }>
        }
      }
      expect(reconcile.skipped).toBe(false)
      expect(reconcile.stats.mismatchCount).toBeGreaterThanOrEqual(1)
      const badRecon = reconcile.stats.mismatches.find((row) => row.userId === 'u_recon_bad')
      expect(badRecon).toBeDefined()
      expect(badRecon?.orderIds).toContain('ord_recon_bad')
    },
    60_000
  )

  it(
    '场景 18：链接点击归因只接受同码同邀请人且在窗口内的点击',
    async () => {
      const inviterId = 'u_touch_inviter'
      await insertUser(inviterId, '13900000055')
      await insertInviteCode('ic_touch', inviterId, '67892345')

      const touch = await ctx.referralService.touch({
        code: '67892345',
        ip: '10.2.0.1',
        userAgent: 'integration-touch',
        channel: 'poster',
      })
      expect(touch.valid).toBe(true)
      expect(touch.touchId).toBeTruthy()

      const validUser = 'u_touch_valid'
      await insertUser(validUser, '13900000056')
      const validBound = await ctx.withTransaction((conn) =>
        ctx.referralService.bindNewUserTx(conn, {
          userId: validUser,
          inviteCode: '67892345',
          inviteTouchId: touch.touchId,
          ip: '10.2.0.2',
          userAgent: 'integration',
        })
      )
      expect(validBound).toBe(true)
      const validRelation = await relationOfInvitee(validUser)
      expect(validRelation).toMatchObject({
        inviterId,
        clickEventId: touch.touchId,
        channel: 'poster',
        status: 'pending_verify',
      })

      const expiredUser = 'u_touch_expired'
      await insertUser(expiredUser, '13900000057')
      await insertInviteEvent({
        id: 'ie_touch_expired',
        inviterId,
        eventType: 'click',
        code: '67892345',
        createdAt: daysAgo(40),
      })
      const expiredBound = await ctx.withTransaction((conn) =>
        ctx.referralService.bindNewUserTx(conn, {
          userId: expiredUser,
          inviteCode: '67892345',
          inviteTouchId: 'ie_touch_expired',
        })
      )
      expect(expiredBound).toBe(false)
      expect(await relationOfInvitee(expiredUser)).toBeNull()

      const mismatchUser = 'u_touch_mismatch'
      await insertUser(mismatchUser, '13900000058')
      await insertInviteEvent({
        id: 'ie_touch_mismatch',
        inviterId,
        eventType: 'click',
        code: '78923456',
        createdAt: daysAgo(1),
      })
      const mismatchBound = await ctx.withTransaction((conn) =>
        ctx.referralService.bindNewUserTx(conn, {
          userId: mismatchUser,
          inviteCode: '67892345',
          inviteTouchId: 'ie_touch_mismatch',
        })
      )
      expect(mismatchBound).toBe(false)
      expect(await relationOfInvitee(mismatchUser)).toBeNull()

      const wrongTypeUser = 'u_touch_wrong_type'
      await insertUser(wrongTypeUser, '13900000059')
      await insertInviteEvent({
        id: 'ie_touch_wrong_type',
        inviterId,
        eventType: 'register',
        code: '67892345',
        createdAt: daysAgo(1),
      })
      const wrongTypeBound = await ctx.withTransaction((conn) =>
        ctx.referralService.bindNewUserTx(conn, {
          userId: wrongTypeUser,
          inviteCode: '67892345',
          inviteTouchId: 'ie_touch_wrong_type',
        })
      )
      expect(wrongTypeBound).toBe(false)
      expect(await relationOfInvitee(wrongTypeUser)).toBeNull()
    },
    20_000
  )

  it('影子核验：逐单重算金额并暴露影子期实盘流水', async () => {
    const inviterId = 'u_shadow'
    const createdAt = '2026-01-01 10:00:00'
    await insertUser(inviterId, '13900000014')
    await insertRecord({
      id: 'wr_shadow_ok',
      userId: inviterId,
      type: 'referral_share',
      amountCents: 800,
      orderId: 'ord_shadow_ok',
      isShadow: true,
      createdAt,
      calcSnapshot: {
        schemaVersion: 1,
        orderPriceCents: 10000,
        rateBps: 800,
        mode: 'shadow',
      },
    })
    await insertRecord({
      id: 'wr_shadow_bad',
      userId: inviterId,
      type: 'referral_share',
      amountCents: 799,
      orderId: 'ord_shadow_bad',
      isShadow: true,
      createdAt,
      calcSnapshot: {
        schemaVersion: 1,
        orderPriceCents: 10000,
        rateBps: 800,
        mode: 'shadow',
      },
    })
    await insertRecord({
      id: 'wr_shadow_live',
      userId: inviterId,
      type: 'referral_share',
      amountCents: 800,
      orderId: 'ord_shadow_live',
      createdAt,
      calcSnapshot: {
        schemaVersion: 1,
        orderPriceCents: 10000,
        rateBps: 800,
        mode: 'live',
      },
    })

    process.env.REFERRAL_SHARE_MODE = 'shadow'
    const report = await ctx.walletService.getShadowReport({
      startDate: '2026-01-01',
      endDate: '2026-01-01',
    })
    expect(report).toMatchObject({
      status: 'mismatch',
      recordCount: 2,
      amountCents: 1599,
      checkedCount: 2,
      mismatchCount: 1,
      liveModeCount: 1,
    })
    const mismatches = report.mismatches as Array<{ orderId: string; diffCents: number }>
    expect(mismatches[0]).toMatchObject({ orderId: 'ord_shadow_bad', diffCents: -1 })
    const liveRecords = report.liveModeRecords as Array<{ orderId: string }>
    expect(liveRecords[0]?.orderId).toBe('ord_shadow_live')
  })
})