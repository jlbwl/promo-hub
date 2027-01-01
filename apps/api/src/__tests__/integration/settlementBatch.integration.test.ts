/**
 * 财务域真实库集成测试（B1）。
 *
 * 默认跳过，避免没有 MySQL 的环境（含 CI）失败。启用方式：
 *   RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration/settlementBatch.integration.test.ts
 *
 * 连接只指向本地独立测试库，默认 127.0.0.1:3306 root 空密码，
 * 可用 TEST_DB_HOST / TEST_DB_PORT / TEST_DB_USER / TEST_DB_PASSWORD / TEST_DB_NAME 覆盖。
 * 测试开始前重建库、跑全量迁移，结束后删除库；不会读取或写入任何生产连接。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql, { type Pool } from 'mysql2/promise'
import type { TeamTailPreviewResult, TeamTailPreviewTeam } from '../../data/teamTailPreview.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_DB_NAME || 'promo_hub_integration_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const DB_CONFIG = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
}

type DbTestContext = {
  pool: Pool
  service: InstanceType<
    typeof import('../../services/SettlementService.js').SettlementService
  >
  generateTeamTailSettlementDrafts: typeof import('../../data/teamTailSettlement.js').generateTeamTailSettlementDrafts
  confirmTeamTailSettlement: typeof import('../../data/teamTailSettlement.js').confirmTeamTailSettlement
  readTeamTailSettlement: typeof import('../../data/teamTailSettlement.js').readTeamTailSettlement
  readTeamTailSettlementDetail: typeof import('../../data/teamTailSettlement.js').readTeamTailSettlementDetail
  readSettlementBatch: typeof import('../../data/settlement.js').readSettlementBatch
  readSettlementItemsByBatch: typeof import('../../data/settlement.js').readSettlementItemsByBatch
}

let ctx!: DbTestContext

const manager = { id: 'mgr-int-1', role: 'manager' as const, name: '集成测试经理' }
const admin = { id: 'admin-int-1', role: 'admin' as const, name: '集成测试管理员' }
const promoter = { id: 'user-int-1' }
const productId = 'prod-int-1'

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
      NODE_ENV: 'development', // knexfile 只有 development/production 两个环境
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

async function insertOrder(id: string, overrides: Record<string, unknown> = {}): Promise<void> {
  const row = {
    id,
    managerId: manager.id,
    productName: '集成测试产品',
    productPrice: 100,
    userName: '测试用户',
    userPhone: '13800000000',
    teamName: '集成测试团队',
    fundAccount: '6222000000000000',
    status: 'approved',
    deleted: 0,
    completedAt: null,
    ...overrides,
  }
  await ctx.pool.query(
    `INSERT INTO orders
      (id, managerId, productName, productPrice, userName, userPhone, teamName, fundAccount, status, deleted, completedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.managerId,
      row.productName,
      row.productPrice,
      row.userName,
      row.userPhone,
      row.teamName,
      row.fundAccount,
      row.status,
      row.deleted,
      row.completedAt,
    ]
  )
}

/** 显式建佣金记录：只看订单状态无法证明「佣金没有提前置为已发放」 */
async function insertCommission(orderId: string): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO commissions (id, orderId, userId, managerId, productName, amount, status, amountCents)
     VALUES (?, ?, ?, ?, ?, '10.00', 'pending', 1000)`,
    [`cm_${orderId}`, orderId, promoter.id, manager.id, '集成测试产品']
  )
}

/** 佣金快照：尾款预览与打款的前置，缺失会被挡成「缺少佣金快照」 */
async function insertCommissionSnapshot(orderId: string): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO commission_snapshots
      (id, orderId, productId, productNameSnapshot, productPriceCents, prepayAmountCents, tailAmountCents)
     VALUES (?, ?, ?, ?, 10000, 0, 10000)`,
    [`snap_${orderId}`, orderId, productId, '集成测试产品']
  )
}

type OrderState = {
  status: string
  settledAt: string | null
  payoutBatchId: string | null
}

type CommissionState = { status: string; paidAt: string | null }

async function readOrderState(orderId: string): Promise<OrderState> {
  const [rows] = await ctx.pool.query(
    'SELECT status, settledAt, payoutBatchId FROM orders WHERE id = ?',
    [orderId]
  )
  const row = (rows as OrderState[])[0]
  return {
    status: row.status,
    settledAt: row.settledAt ? String(row.settledAt) : null,
    payoutBatchId: row.payoutBatchId || null,
  }
}

async function readCommissionState(orderId: string): Promise<CommissionState> {
  const [rows] = await ctx.pool.query('SELECT status, paidAt FROM commissions WHERE orderId = ?', [
    orderId,
  ])
  const row = (rows as CommissionState[])[0]
  return { status: row.status, paidAt: row.paidAt ? String(row.paidAt) : null }
}

async function countMarkPaidOps(orderId: string): Promise<number> {
  const [rows] = await ctx.pool.query(
    "SELECT COUNT(*) AS cnt FROM commission_settlement_operations WHERE orderId = ? AND action = 'mark_paid'",
    [orderId]
  )
  return Number((rows as Array<{ cnt: number }>)[0].cnt)
}

/**
 * 经理交款闭环：建批 → 登记付款 → 平台复核通过。
 * 复核通过后批次 completed，但订单/佣金不应被推进（真实打款见团队尾款流程）。
 */
async function createReviewedManagerBatch(
  orderId: string,
  key: string
): Promise<{ batchId: string; amountCents: number }> {
  await insertOrder(orderId, { completedAt: '2026-03-01 10:00:00' })
  await insertCommission(orderId)
  await insertCommissionSnapshot(orderId)

  const created = await ctx.service.createBatch(
    { orderIds: [orderId], idempotencyKey: `${key}-create` },
    manager
  )
  const batch = created.batch as Record<string, unknown>
  const batchId = String(batch.id)
  const amountCents = Number(batch.totalPayableCents)

  await ctx.service.registerFunding(
    batchId,
    { amountCents, fundingAccount: '集成测试账户', fundingVoucherNo: `FV-${key}` },
    manager
  )
  const reviewed = await ctx.service.reviewFunding(batchId, 'approve', '', admin)
  expect((reviewed.batch as Record<string, unknown>).status).toBe('completed')

  return { batchId, amountCents }
}

/**
 * 生成并确认团队尾款快照，准备好打款凭证（不打款）。
 * 尾款双重前置要求源批次 completed + fundingConfirmedAt，由 createReviewedManagerBatch 满足。
 */
async function prepareConfirmedTeamTail(batchId: string, key: string): Promise<{
  settlementId: string
  netAmountCents: number
  voucherId: string
  voucherNo: string
}> {
  const generated = await ctx.service.generateTeamTailSettlements(batchId, admin)
  expect(generated.createdCount).toBe(1)
  const settlement = generated.settlements[0]
  const settlementId = settlement.id
  const netAmountCents = Number(settlement.netAmountCents)
  expect(netAmountCents).toBeGreaterThan(0)

  const confirmed = await ctx.service.confirmTeamTailSettlement(settlementId, { remark: '' }, admin)
  expect(confirmed.settlement.status).toBe('confirmed')

  const voucherId = `tv_${key}`
  const voucherNo = `TT-V-${key}`
  await ctx.pool.query(
    `INSERT INTO settlement_vouchers
      (id, scope, batchId, itemId, fileUrl, storageKey, fileHash, fileName, mime, size, uploadedBy, reviewStatus)
     VALUES (?, 'team_tail_payout', ?, ?, '', ?, ?, 'tail.png', 'image/png', 1, ?, 'pending')`,
    [voucherId, batchId, settlementId, `team-tail/${key}`, `hash-${key}`, admin.id]
  )
  return { settlementId, netAmountCents, voucherId, voucherNo }
}

/**
 * 插入一条已复核批次。
 *
 * 尾款双重前置（§12.7）要求源批次同时满足「复核通过 + 交款确认」，迁移
 * 20261231140000 也把「completed/funded 批次必有 fundingConfirmedAt/By」变成了
 * 库内不变量；因此这里同步写入交款确认，口径与迁移回填一致
 * （时间取 COALESCE(completedAt, createdAt)，确认人补系统回填标识）。
 * 少了这两个字段就是生产不可能出现的状态，确认尾款会被 gate 拦成
 * BATCH_FUNDING_NOT_CONFIRMED。
 */
async function insertBatchRow(params: {
  id: string
  batchNo: string
  createdAt: string
  completedAt: string | null
}): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO settlement_batches
      (id, batchNo, managerId, managerNameSnapshot, status, settleMode, totalPayableCents, itemCount,
       idempotencyKey, requestHash, createdBy, remark, createdAt, updatedAt, completedAt,
       fundingConfirmedAt, fundingConfirmedBy)
     VALUES (?, ?, ?, ?, 'completed', 'manager_only', 0, 0, ?, '', ?, '', ?, ?, ?, ?, ?)`,
    [
      params.id,
      params.batchNo,
      manager.id,
      '集成测试团队',
      `key-${params.id}`,
      manager.id,
      params.createdAt,
      params.createdAt,
      params.completedAt,
      params.completedAt || params.createdAt,
      'system-backfill',
    ]
  )
}

/**
 * 插入一条「历史团队结算」批次（legacy_team_payout）并停在待复核。
 * 这类批次复核通过只到 funded，仍走逐笔确认，绝不能直接写订单/佣金为已发放。
 */
async function insertLegacyFundingPendingBatch(params: {
  id: string
  batchNo: string
  orderId: string
}): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO settlement_batches
      (id, batchNo, managerId, managerNameSnapshot, status, settleMode, totalPayableCents, itemCount,
       idempotencyKey, requestHash, createdBy, remark, createdAt, updatedAt,
       fundingAmountCents, fundingAccount, fundingRegisteredBy, fundingRegisteredAt)
     VALUES (?, ?, ?, ?, 'funded_pending_review', 'legacy_team_payout', 10000, 1,
             ?, '', ?, '', '2026-03-01 10:00:00', '2026-03-01 10:00:00',
             10000, '集成测试账户', ?, '2026-03-01 10:00:00')`,
    [params.id, params.batchNo, manager.id, '集成测试团队', `key-${params.id}`, manager.id, manager.id]
  )
  await ctx.pool.query('UPDATE orders SET payoutBatchId = ? WHERE id = ?', [params.id, params.orderId])
}

function makePreview(params: {
  batchId: string
  periodAt: string
  team: Partial<TeamTailPreviewTeam>
}): TeamTailPreviewResult {
  const team: TeamTailPreviewTeam = {
    teamKey: 'team-int-1',
    managerId: manager.id,
    teamName: '集成测试团队',
    orderCount: 0,
    qualifiedCount: 0,
    qualifiedTailCents: 0,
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
    preCarryNetAmountCents: 0,
    carryInCents: 0,
    carryInSources: [],
    netAmountCents: 0,
    settlementDirection: 'payable',
    carryoverCents: 0,
    ...params.team,
  }
  return {
    batch: {
      id: params.batchId,
      batchNo: params.batchId,
      status: 'completed',
      settleMode: 'manager_only',
      managerId: manager.id,
      managerNameSnapshot: '集成测试团队',
      completedAt: params.periodAt,
      fundingConfirmedAt: null,
    },
    teams: [team],
    orders: [],
    totals: {
      teamCount: 1,
      orderCount: 0,
      qualifiedCount: 0,
      qualifiedTailCents: team.qualifiedTailCents,
      prepayRolledIntoTailCents: team.prepayRolledIntoTailCents,
      paidTailDeductionCents: team.paidTailDeductionCents,
      rejectedCount: 0,
      rejectedPaidPrepayCents: 0,
      rejectedPaidTailCents: 0,
      refundedCents: 0,
      offsetRecoveredCents: 0,
      rejectedDeductionCents: team.rejectedDeductionCents,
      pendingCount: 0,
      pendingTailCents: 0,
      exceptionCount: 0,
      carryInCents: team.carryInCents,
      netAmountCents: team.netAmountCents,
    },
    generatedAt: params.periodAt,
  }
}

async function expectRejected(
  promise: Promise<unknown>,
  statusCode: number,
  reason?: string
): Promise<void> {
  try {
    await promise
  } catch (error) {
    const err = error as { statusCode?: number; details?: { reason?: string } }
    expect(err.statusCode).toBe(statusCode)
    if (reason) expect(err.details?.reason).toBe(reason)
    return
  }
  throw new Error(`预期被拒绝（statusCode=${statusCode}），实际成功`)
}

describeDb('财务域真实库集成测试', () => {
  beforeAll(async () => {
    await recreateDatabase()
    runMigrations()

    // 先固定 DB_*，再动态加载依赖 db 单例的模块，确保连接指向测试库而不是 apps/api/.env
    process.env.DB_HOST = DB_CONFIG.host
    process.env.DB_PORT = String(DB_CONFIG.port)
    process.env.DB_USER = DB_CONFIG.user
    process.env.DB_PASSWORD = DB_CONFIG.password
    process.env.DB_NAME = DB_NAME
    process.env.NODE_ENV = 'test'

    const dbModule = await import('../../db.js')
    const svcModule = await import('../../services/SettlementService.js')
    const tailModule = await import('../../data/teamTailSettlement.js')
    const settlementModule = await import('../../data/settlement.js')

    ctx = {
      pool: dbModule.default,
      service: new svcModule.SettlementService(),
      generateTeamTailSettlementDrafts: tailModule.generateTeamTailSettlementDrafts,
      confirmTeamTailSettlement: tailModule.confirmTeamTailSettlement,
      readTeamTailSettlement: tailModule.readTeamTailSettlement,
      readTeamTailSettlementDetail: tailModule.readTeamTailSettlementDetail,
      readSettlementBatch: settlementModule.readSettlementBatch,
      readSettlementItemsByBatch: settlementModule.readSettlementItemsByBatch,
    }

    // 佣金表对 managers / users 有外键，先落测试经理与推广者，避免 fixture 被外键拦住
    await ctx.pool.query(
      `INSERT INTO managers (id, username, password, name, teamName, status, accountType, role)
       VALUES (?, ?, '', ?, ?, 'active', 'manager', 'manager')`,
      [manager.id, 'int_manager', '集成测试经理', '集成测试团队']
    )
    await ctx.pool.query(
      `INSERT INTO users (id, phone, password, nickname, status) VALUES (?, ?, '', ?, 'active')`,
      [promoter.id, '13900000000', '集成测试推广者']
    )
    // 佣金快照对 products 有外键
    await ctx.pool.query(
      `INSERT INTO products (id, title, price, status, stock, managerId) VALUES (?, ?, 100, 'active', 1, ?)`,
      [productId, '集成测试产品', manager.id]
    )
  }, 180_000)

  afterAll(async () => {
    if (ctx?.pool) await ctx.pool.end()
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('批次全生命周期：建批次 → 登记付款 → 平台复核通过', async () => {
    await insertOrder('ord-life-1')

    const created = await ctx.service.createBatch(
      { orderIds: ['ord-life-1'], idempotencyKey: 'lifecycle-key-1' },
      manager
    )
    const batch = created.batch as Record<string, unknown>
    expect(batch.status).toBe('pending_funding')
    expect(Number(batch.totalPayableCents)).toBe(10000)

    // 同一幂等键 + 同请求内容：返回原批次并标记 replayed
    const replay = await ctx.service.createBatch(
      { orderIds: ['ord-life-1'], idempotencyKey: 'lifecycle-key-1' },
      manager
    )
    expect(replay.replayed).toBe(true)
    expect((replay.batch as Record<string, unknown>).id).toBe(batch.id)

    // 金额不一致 → 409
    await expectRejected(
      ctx.service.registerFunding(
        String(batch.id),
        { amountCents: 1, fundingAccount: '测试账户' },
        manager
      ),
      409,
      'AMOUNT_MISMATCH'
    )

    const funded = await ctx.service.registerFunding(
      String(batch.id),
      { amountCents: 10000, fundingAccount: '测试账户', fundingVoucherNo: 'V-1' },
      manager
    )
    expect((funded.batch as Record<string, unknown>).status).toBe('funded_pending_review')

    // 已登记付款后不可撤销
    await expectRejected(
      ctx.service.cancelBatch(String(batch.id), '不应成功', manager),
      409,
      'BATCH_NOT_CANCELABLE'
    )

    const reviewed = await ctx.service.reviewFunding(String(batch.id), 'approve', '', admin)
    expect((reviewed.batch as Record<string, unknown>).status).toBe('completed')
    expect((reviewed.batch as Record<string, unknown>).fundingConfirmedBy).toBe(admin.id)

    const [orderRows] = await ctx.pool.query('SELECT payoutBatchId FROM orders WHERE id = ?', [
      'ord-life-1',
    ])
    expect((orderRows as Array<{ payoutBatchId: string | null }>)[0].payoutBatchId).toBe(batch.id)
  })

  it('经理撤销未付款批次：状态与订单占用同时释放', async () => {
    await insertOrder('ord-cancel-1')
    const created = await ctx.service.createBatch(
      { orderIds: ['ord-cancel-1'], idempotencyKey: 'cancel-key-1' },
      manager
    )
    const batchId = String((created.batch as Record<string, unknown>).id)

    const canceled = await ctx.service.cancelBatch(batchId, '集成测试撤销', manager)
    expect((canceled.batch as Record<string, unknown>).status).toBe('canceled')

    const [orderRows] = await ctx.pool.query('SELECT payoutBatchId FROM orders WHERE id = ?', [
      'ord-cancel-1',
    ])
    expect((orderRows as Array<{ payoutBatchId: string | null }>)[0].payoutBatchId).toBeNull()

    const items = await ctx.readSettlementItemsByBatch(batchId)
    expect(items).toHaveLength(1)
    expect(items[0].status).toBe('canceled')
  })

  it('并发入批：同一订单只能进入一个批次，另一个请求返回 409', async () => {
    await insertOrder('ord-concurrent-1')

    const results = await Promise.allSettled([
      ctx.service.createBatch(
        { orderIds: ['ord-concurrent-1'], idempotencyKey: 'concurrent-key-a' },
        manager
      ),
      ctx.service.createBatch(
        { orderIds: ['ord-concurrent-1'], idempotencyKey: 'concurrent-key-b' },
        manager
      ),
    ])

    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)

    const reason = (rejected[0] as PromiseRejectedResult).reason as {
      statusCode?: number
      code?: string
      message?: string
      details?: { reason?: string }
    }
    // 并发冲突必须是业务 409，不允许死锁等基础设施错误冒泡为 500
    expect(reason.statusCode).toBe(409)
    expect([
      'ORDER_ALREADY_IN_BATCH',
      'ORDER_NOT_ELIGIBLE',
      'BATCH_NO_CONFLICT',
      'BATCH_RETRY_EXHAUSTED',
      'IDEMPOTENCY_KEY_REUSED',
    ]).toContain(reason.details?.reason)

    const [activeRows] = await ctx.pool.query(
      'SELECT COUNT(*) AS cnt FROM settlement_items WHERE orderId = ? AND active = 1',
      ['ord-concurrent-1']
    )
    expect(Number((activeRows as Array<{ cnt: number }>)[0].cnt)).toBe(1)
  })

  it('并发建批：多个不同订单同时入批全部成功，批次号唯一且无 500', async () => {
    const orderIds = Array.from({ length: 8 }, (_, i) => `ord-parallel-${i + 1}`)
    await Promise.all(orderIds.map((id) => insertOrder(id)))

    const results = await Promise.allSettled(
      orderIds.map((orderId, index) =>
        ctx.service.createBatch(
          { orderIds: [orderId], idempotencyKey: `parallel-key-${index + 1}` },
          manager
        )
      )
    )

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    // 发号改为序列表单行锁后，并发建批不应再出现死锁/500
    expect(
      rejected.map((item) => {
        const err = item.reason as { statusCode?: number; code?: string; message?: string }
        return { statusCode: err.statusCode, code: err.code, message: err.message }
      })
    ).toHaveLength(0)

    const batchNos = results.map((result) =>
      String((result as PromiseFulfilledResult<{ batchNo?: string }>).value.batchNo || '')
    )
    expect(batchNos.every((no) => /^ST\d{14}$/.test(no))).toBe(true)
    expect(new Set(batchNos).size).toBe(orderIds.length)
  })

  it('往期挂账在下期生成时被抵扣并写入关联', async () => {
    await insertBatchRow({
      id: 'batch-carry-source',
      batchNo: 'BATCH-CARRY-SOURCE',
      createdAt: '2026-01-01 10:00:00',
      completedAt: '2026-01-01 10:00:00',
    })
    await insertBatchRow({
      id: 'batch-carry-target',
      batchNo: 'BATCH-CARRY-TARGET',
      createdAt: '2026-02-01 10:00:00',
      completedAt: '2026-02-01 10:00:00',
    })

    const sourceBatch = await ctx.readSettlementBatch('batch-carry-source')
    const targetBatch = await ctx.readSettlementBatch('batch-carry-target')
    expect(sourceBatch).not.toBeNull()
    expect(targetBatch).not.toBeNull()

    // 上期：净额 -50 元，确认后成为 pending 挂账
    const sourcePreview = makePreview({
      batchId: 'batch-carry-source',
      periodAt: '2026-01-01 10:00:00',
      team: {
        rejectedDeductionCents: 5000,
        preCarryNetAmountCents: -5000,
        netAmountCents: -5000,
        settlementDirection: 'carryover',
        carryoverCents: 5000,
      },
    })
    const sourceGenerated = await ctx.generateTeamTailSettlementDrafts({
      batch: sourceBatch!,
      preview: sourcePreview,
      operator: manager,
    })
    expect(sourceGenerated.createdCount).toBe(1)
    const source = sourceGenerated.settlements[0]
    expect(source.carryoverCents).toBe(5000)

    const confirmed = await ctx.confirmTeamTailSettlement({
      id: source.id,
      remark: '',
      carryoverMemo: '集成测试挂账',
      operator: manager,
    })
    expect(confirmed.ok).toBe(true)
    if (!confirmed.ok) throw new Error('确认挂账来源失败')
    expect(confirmed.settlement.carryoverStatus).toBe('pending')

    // 下期：本期净额 30 元，抵扣上期 50 元 → -20 元继续挂账
    const targetPreview = makePreview({
      batchId: 'batch-carry-target',
      periodAt: '2026-02-01 10:00:00',
      team: {
        qualifiedTailCents: 3000,
        preCarryNetAmountCents: 3000,
        netAmountCents: 3000,
        settlementDirection: 'payable',
        carryoverCents: 0,
      },
    })
    const targetGenerated = await ctx.generateTeamTailSettlementDrafts({
      batch: targetBatch!,
      preview: targetPreview,
      operator: manager,
    })
    expect(targetGenerated.createdCount).toBe(1)
    const target = targetGenerated.settlements[0]
    expect(target.carryInCents).toBe(5000)
    expect(target.netAmountCents).toBe(-2000)
    expect(target.carryoverCents).toBe(2000)
    expect(target.settlementDirection).toBe('carryover')

    const detail = await ctx.readTeamTailSettlementDetail(target.id)
    expect(detail).not.toBeNull()
    expect(detail!.carryInLinks).toHaveLength(1)
    expect(detail!.carryInLinks[0].amountCents).toBe(5000)

    const consumedSource = await ctx.readTeamTailSettlement(source.id)
    expect(consumedSource?.carryoverStatus).toBe('used')
    expect(consumedSource?.carryoverUsedBySettlementId).toBe(target.id)
  })

  it('DB-01 经理交款复核通过只完成交款确认：订单/佣金都不提前置为已发放', async () => {
    const orderId = 'ord-db01-1'
    const { batchId } = await createReviewedManagerBatch(orderId, 'db01')

    const batch = await ctx.readSettlementBatch(batchId)
    expect(batch?.status).toBe('completed')
    expect(batch?.fundingConfirmedBy).toBe(admin.id)
    expect(batch?.completedAt).toBeTruthy()

    const order = await readOrderState(orderId)
    expect(order.status).toBe('approved') // 未被推进为 settled
    expect(order.settledAt).toBeNull()
    expect(order.payoutBatchId).toBe(batchId) // 仍占用本批次

    const commission = await readCommissionState(orderId)
    expect(commission.status).toBe('pending')
    expect(commission.paidAt).toBeNull()

    expect(await countMarkPaidOps(orderId)).toBe(0)
  })

  it('DB-02 真实尾款打款后订单才 settled、佣金才 paid', async () => {
    const orderId = 'ord-db02-1'
    const { batchId } = await createReviewedManagerBatch(orderId, 'db02')
    const prepared = await prepareConfirmedTeamTail(batchId, 'db02')

    const paid = await ctx.service.payTeamTailSettlement(
      prepared.settlementId,
      {
        amountCents: prepared.netAmountCents,
        voucherId: prepared.voucherId,
        voucherNo: prepared.voucherNo,
      },
      admin
    )
    expect(paid.alreadyPaid).toBe(false)
    expect(paid.paidOrderCount).toBe(1)

    const order = await readOrderState(orderId)
    expect(order.status).toBe('settled')
    expect(order.settledAt).toBeTruthy()

    const commission = await readCommissionState(orderId)
    expect(commission.status).toBe('paid')
    expect(commission.paidAt).toBeTruthy()

    expect(await countMarkPaidOps(orderId)).toBeGreaterThanOrEqual(1)
  })

  it('DB-03 重复打款 alreadyPaid：不新增 mark_paid、不重复改写订单与佣金', async () => {
    const orderId = 'ord-db03-1'
    const { batchId } = await createReviewedManagerBatch(orderId, 'db03')
    const prepared = await prepareConfirmedTeamTail(batchId, 'db03')

    const first = await ctx.service.payTeamTailSettlement(
      prepared.settlementId,
      {
        amountCents: prepared.netAmountCents,
        voucherId: prepared.voucherId,
        voucherNo: prepared.voucherNo,
      },
      admin
    )
    expect(first.alreadyPaid).toBe(false)

    const afterFirstOrder = await readOrderState(orderId)
    const afterFirstCommission = await readCommissionState(orderId)
    const afterFirstOps = await countMarkPaidOps(orderId)
    expect(afterFirstOrder.status).toBe('settled')
    expect(afterFirstCommission.status).toBe('paid')

    const second = await ctx.service.payTeamTailSettlement(
      prepared.settlementId,
      {
        amountCents: prepared.netAmountCents,
        voucherId: prepared.voucherId,
        voucherNo: prepared.voucherNo,
      },
      admin
    )
    expect(second.alreadyPaid).toBe(true)
    expect(second.paidOrderCount).toBe(0)

    expect(await countMarkPaidOps(orderId)).toBe(afterFirstOps)
    expect(await readOrderState(orderId)).toEqual(afterFirstOrder)
    expect(await readCommissionState(orderId)).toEqual(afterFirstCommission)
  })

  it('DB-04 复核驳回只退回 pending_funding，legacy 复核通过只到 funded，两条路径都不写发放', async () => {
    // 路径 A：经理批次复核驳回
    const rejectOrderId = 'ord-db04-reject-1'
    await insertOrder(rejectOrderId, { completedAt: '2026-03-01 10:00:00' })
    await insertCommission(rejectOrderId)
    const created = await ctx.service.createBatch(
      { orderIds: [rejectOrderId], idempotencyKey: 'db04-reject-create' },
      manager
    )
    const rejectBatch = created.batch as Record<string, unknown>
    const rejectBatchId = String(rejectBatch.id)
    await ctx.service.registerFunding(
      rejectBatchId,
      {
        amountCents: Number(rejectBatch.totalPayableCents),
        fundingAccount: '集成测试账户',
        fundingVoucherNo: 'FV-db04-reject',
      },
      manager
    )
    const rejected = await ctx.service.reviewFunding(rejectBatchId, 'reject', '金额不符', admin)
    expect((rejected.batch as Record<string, unknown>).status).toBe('pending_funding')

    const rejectedOrder = await readOrderState(rejectOrderId)
    expect(rejectedOrder.status).toBe('approved')
    expect(rejectedOrder.settledAt).toBeNull()
    expect(rejectedOrder.payoutBatchId).toBe(rejectBatchId)
    expect((await readCommissionState(rejectOrderId)).status).toBe('pending')
    expect(await countMarkPaidOps(rejectOrderId)).toBe(0)

    // 路径 B：历史团队结算批次复核通过只到 funded
    const legacyOrderId = 'ord-db04-legacy-1'
    await insertOrder(legacyOrderId, { completedAt: '2026-03-01 10:00:00' })
    await insertCommission(legacyOrderId)
    await insertLegacyFundingPendingBatch({
      id: 'batch-db04-legacy',
      batchNo: 'BATCH-DB04-LEGACY',
      orderId: legacyOrderId,
    })

    const legacyReviewed = await ctx.service.reviewFunding(
      'batch-db04-legacy',
      'approve',
      '',
      admin
    )
    expect((legacyReviewed.batch as Record<string, unknown>).status).toBe('funded')

    const legacyOrder = await readOrderState(legacyOrderId)
    expect(legacyOrder.status).toBe('approved')
    expect(legacyOrder.settledAt).toBeNull()
    expect(legacyOrder.payoutBatchId).toBe('batch-db04-legacy')
    expect((await readCommissionState(legacyOrderId)).status).toBe('pending')
    expect(await countMarkPaidOps(legacyOrderId)).toBe(0)
  })
})
