/**
 * P1-A 迁移起点②真实库集成测试（DB-07）：
 * 「0032 已执行且错误外键 fk_settlement_vouchers_batchId 仍存在」的脱敏快照。
 *
 * 快照构造（生产实测就是这一状态：0032 批次 29 已执行、外键指向 settlement_batches、
 * receipt_funding 凭证 0 行，因此外键可以成功建上）：
 *   1. 空库跑全量迁移（含本仓库修复后的 0032，不再建该外键）；
 *   2. 造齐既有资金数据（批次 + batch_funding 凭证 + 应收单）；
 *   3. 手工把错误外键加回来，复现「0032 旧版本执行过」的库；
 *   4. 从 knex_migrations 删掉修复迁移记录，再跑 migrate:latest，等价于生产升级路径。
 *
 * 断言：修复迁移只删目标外键，既有凭证与资金数据一行不变，随后 receipt_funding
 * 凭证上传成功；down 为空操作，不会把错误外键加回来。
 *
 * 默认跳过，启用：RUN_DB_INTEGRATION=1 npx vitest run <本文件>
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import knexFactory, { type Knex } from 'knex'
import mysql, { type Pool } from 'mysql2/promise'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_RECEIPT_FK_REPAIR_DB_NAME || 'promo_hub_receipt_fk_repair_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_RECEIPT_FK_REPAIR_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const REPAIR_MIGRATION = '20270101090000_repair_receipt_voucher_fk.ts'
const BAD_FK = 'fk_settlement_vouchers_batchId'

const DB_CONFIG = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
}

interface Ctx {
  pool: Pool
  service: InstanceType<
    typeof import('../../services/PlatformReceiptService.js').PlatformReceiptService
  >
}

let ctx!: Ctx
const admin = { id: 'admin-int-repair', role: 'admin' as const, name: '集成测试管理员' }

async function recreateDatabase(): Promise<void> {
  const conn = await mysql.createConnection(DB_CONFIG)
  await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
  await conn.query(
    `CREATE DATABASE \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  )
  await conn.end()
}

function knexEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    NODE_ENV: 'development',
    DB_HOST: DB_CONFIG.host,
    DB_PORT: String(DB_CONFIG.port),
    DB_USER: DB_CONFIG.user,
    DB_PASSWORD: DB_CONFIG.password,
    DB_NAME,
  }
}

function runMigrations(): void {
  const result = spawnSync(join(API_DIR, 'node_modules', '.bin', 'knex'), ['migrate:latest'], {
    cwd: API_DIR,
    encoding: 'utf8',
    env: knexEnv(),
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `knex migrate:latest 失败（exit=${result.status}）\n${result.stdout || ''}\n${result.stderr || ''}`
    )
  }
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [result] = await ctx.pool.query(sql, params)
  return result as T[]
}

async function badFkExists(): Promise<boolean> {
  const found = await rows<{ CONSTRAINT_NAME: string }>(
    `SELECT CONSTRAINT_NAME
       FROM information_schema.REFERENTIAL_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'settlement_vouchers'
        AND CONSTRAINT_NAME = ?`,
    [BAD_FK]
  )
  return found.length > 0
}

async function snapshotTable(table: string): Promise<string> {
  const data = await rows<Record<string, unknown>>(`SELECT * FROM ?? ORDER BY id`, [table])
  return JSON.stringify(data)
}

function voucherInput(fileHash: string): {
  storageKey: string
  fileName: string
  mime: string
  size: number
  fileHash: string
} {
  return {
    storageKey: `receipt-${fileHash.slice(0, 8)}.png`,
    fileName: '收款凭证.png',
    mime: 'image/png',
    size: 32,
    fileHash,
  }
}

describeDb('DB-07 起点②：0032 已执行且错误外键存在，跑 migrate:latest 只删该外键', () => {
  beforeAll(async () => {
    await recreateDatabase()
    runMigrations()

    process.env.DB_HOST = DB_CONFIG.host
    process.env.DB_PORT = String(DB_CONFIG.port)
    process.env.DB_USER = DB_CONFIG.user
    process.env.DB_PASSWORD = DB_CONFIG.password
    process.env.DB_NAME = DB_NAME
    process.env.NODE_ENV = 'test'

    const dbModule = await import('../../db.js')
    const svcModule = await import('../../services/PlatformReceiptService.js')
    ctx = { pool: dbModule.default, service: new svcModule.PlatformReceiptService() }
  }, 240_000)

  afterAll(async () => {
    if (ctx?.pool) await ctx.pool.end()
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('只删除 fk_settlement_vouchers_batchId，既有凭证/资金数据不变，随后凭证上传成功', async () => {
    // 1) 既有资金数据：批次 + batch_funding 凭证（外键可以满足），以及一张应收单
    await ctx.pool.query(
      `INSERT INTO managers (id, username, name, teamName, status)
       VALUES ('mgr-fk', 'user-mgr-fk', '外键队', '金卢比-fk', 'active')`
    )
    await ctx.pool.query(
      `INSERT INTO settlement_batches (id, batchNo, managerId, managerNameSnapshot, status, idempotencyKey)
       VALUES ('bat-fk-1', 'B20260101002', 'mgr-fk', '外键队', 'pending_funding', 'bat-fk-1-key')`
    )
    const batchHash = createHash('sha256').update('legacy-batch-voucher').digest('hex')
    await ctx.pool.query(
      `INSERT INTO settlement_vouchers
        (id, scope, batchId, itemId, fileUrl, storageKey, fileHash, fileName, mime, size, uploadedBy)
       VALUES ('v-batch-fk-1', 'batch_funding', 'bat-fk-1', '', '/api/settlement/vouchers/v-batch-fk-1/file',
               'batch-fk.png', ?, '批次交款凭证.png', 'image/png', 20, 'mgr-fk')`,
      [batchHash]
    )
    const created = await ctx.service.ensureReceipt(
      { managerId: 'mgr-fk', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
      admin
    )
    const receiptId = String((created.receipt as Record<string, unknown>).id)

    // 2) 复现起点②：把 0032 旧版本建过的错误外键加回来（此时库内没有 receipt_funding 凭证，
    //    与生产一致，所以外键可以成功建立）
    await ctx.pool.query(
      `ALTER TABLE settlement_vouchers
         ADD CONSTRAINT ${BAD_FK} FOREIGN KEY (batchId) REFERENCES settlement_batches (id)
         ON DELETE RESTRICT ON UPDATE RESTRICT`
    )
    expect(await badFkExists()).toBe(true)

    // 3) 缺陷证据：外键存在时，receipt_funding 凭证写入被数据库直接拒绝
    const blockedHash = createHash('sha256').update('blocked-receipt-voucher').digest('hex')
    const blocked = await ctx.service
      .uploadVoucher(receiptId, voucherInput(blockedHash), admin)
      .then(() => null)
      .catch((error: { code?: string; errno?: number }) => error)
    expect(blocked).not.toBeNull()
    expect([blocked?.code, String(blocked?.errno)]).toContain('ER_NO_REFERENCED_ROW_2')
    const blockedRows = await rows<{ total: number | string }>(
      `SELECT COUNT(1) AS total FROM settlement_vouchers WHERE scope = 'receipt_funding'`
    )
    expect(Number(blockedRows[0]?.total)).toBe(0)

    // 4) 等价于生产升级：修复迁移尚未记录，跑 migrate:latest
    const before = {
      batches: await snapshotTable('settlement_batches'),
      vouchers: await snapshotTable('settlement_vouchers'),
      receipts: await snapshotTable('platform_receipts'),
    }
    await ctx.pool.query('DELETE FROM knex_migrations WHERE name = ?', [REPAIR_MIGRATION])
    runMigrations()

    // 5) 只删目标外键，其他数据一行不变
    expect(await badFkExists()).toBe(false)
    expect(await snapshotTable('settlement_batches')).toBe(before.batches)
    expect(await snapshotTable('settlement_vouchers')).toBe(before.vouchers)
    expect(await snapshotTable('platform_receipts')).toBe(before.receipts)

    const otherFks = (
      await rows<{ CONSTRAINT_NAME: string }>(
        `SELECT CONSTRAINT_NAME
           FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'
            AND TABLE_NAME = 'settlement_items'`
      )
    ).map((row) => row.CONSTRAINT_NAME)
    expect(otherFks).toContain('fk_settlement_items_batchId')
    expect(otherFks).toContain('fk_settlement_items_orderId')

    // 6) 修复后 receipt_funding 凭证上传成功，批次凭证不受影响
    const okHash = createHash('sha256').update('repaired-receipt-voucher').digest('hex')
    const uploaded = await ctx.service.uploadVoucher(receiptId, voucherInput(okHash), admin)
    expect(uploaded.reused).toBe(false)
    const voucherRow = await rows<{ scope: string; batchId: string; fileHash: string }>(
      'SELECT scope, batchId, fileHash FROM settlement_vouchers WHERE id = ?',
      [String((uploaded.voucher as Record<string, unknown>).id)]
    )
    expect(voucherRow[0]).toMatchObject({
      scope: 'receipt_funding',
      batchId: receiptId,
      fileHash: okHash,
    })
    const batchRow = await rows<{ scope: string; batchId: string; fileHash: string }>(
      "SELECT scope, batchId, fileHash FROM settlement_vouchers WHERE id = 'v-batch-fk-1'"
    )
    expect(batchRow[0]).toMatchObject({ scope: 'batch_funding', batchId: 'bat-fk-1', fileHash: batchHash })

    const detail = await ctx.service.getDetail(receiptId, admin)
    expect((detail.vouchers as unknown[]).length).toBe(1)

    // 7) down 为空操作：不回滚该错误外键，也不动数据
    const knexInstance: Knex = knexFactory({
      client: 'mysql2',
      connection: { ...DB_CONFIG, database: DB_NAME },
    })
    try {
      const migration = await import('../../../migrations/20270101090000_repair_receipt_voucher_fk.ts')
      await migration.down(knexInstance)
    } finally {
      await knexInstance.destroy()
    }
    expect(await badFkExists()).toBe(false)
    const finalVouchers = await rows<{ scope: string; total: number | string }>(
      'SELECT scope, COUNT(1) AS total FROM settlement_vouchers GROUP BY scope'
    )
    expect(finalVouchers).toHaveLength(2)
    expect(finalVouchers.map((row) => row.scope).sort()).toEqual([
      'batch_funding',
      'receipt_funding',
    ])
  })
})
