/**
 * P1-A 迁移起点③真实库集成测试（DB-08）：
 * 「迁移记录停在 0031，但库里已有应收单与 receipt_funding 凭证」的脱敏快照。
 *
 * 快照构造：只逐条 `knex migrate:up` 到 0031_settlement_batch_seq.ts（此时
 * settlement_vouchers 还没有任何 batchId 外键），写入应收单 + receipt_funding
 * 凭证，再跑全量 migrate:latest。
 *
 * 断言：全量迁移不因伪孤儿检查失败，历史凭证的 id/scope/batchId/fileHash 全部保留，
 * 迁移后不再出现指向 settlement_batches 的 batchId 外键，凭证仍可读回。
 *
 * 默认跳过，启用：RUN_DB_INTEGRATION=1 npx vitest run <本文件>
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql, { type Connection, type Pool } from 'mysql2/promise'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_RECEIPT_FK_LEGACY_DB_NAME || 'promo_hub_receipt_fk_legacy_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_RECEIPT_FK_LEGACY_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const STOP_AT = '0031_settlement_batch_seq.ts'
const FKS_MIGRATION = '0032_settlement_domain_fks.ts'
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
const admin = { id: 'admin-int-legacy', role: 'admin' as const, name: '集成测试管理员' }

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

function runKnex(args: string[]): void {
  const result = spawnSync(join(API_DIR, 'node_modules', '.bin', 'knex'), args, {
    cwd: API_DIR,
    encoding: 'utf8',
    env: knexEnv(),
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `knex ${args.join(' ')} 失败（exit=${result.status}）\n${result.stdout || ''}\n${result.stderr || ''}`
    )
  }
}

async function appliedNames(conn: Connection): Promise<string[]> {
  const [tables] = await conn.query(
    `SELECT TABLE_NAME FROM information_schema.tables
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'knex_migrations'`
  )
  if ((tables as unknown[]).length === 0) return []
  const [result] = await conn.query('SELECT name FROM knex_migrations ORDER BY id')
  return (result as Array<{ name: string }>).map((row) => row.name)
}

/** 只迁移到 0031：逐条 migrate:up，越过 0032 立即失败 */
async function migrateTo0031(conn: Connection): Promise<void> {
  for (let guard = 0; guard < 60; guard += 1) {
    const applied = await appliedNames(conn)
    if (applied[applied.length - 1] === STOP_AT) return
    if (applied.includes(FKS_MIGRATION)) {
      throw new Error('迁移已越过 0032，起点③快照构造失败')
    }
    runKnex(['migrate:up'])
  }
  throw new Error('migrate:up 循环超过上限，未能停在 0031')
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [result] = await ctx.pool.query(sql, params)
  return result as T[]
}

describeDb('DB-08 起点③：迁移停在 0031 且已有 receipt_funding 凭证，全量迁移不报伪孤儿', () => {
  let seededVouchers: Array<{ id: string; scope: string; batchId: string; fileHash: string }> = []
  let receiptId = ''

  beforeAll(async () => {
    await recreateDatabase()

    const conn = await mysql.createConnection({ ...DB_CONFIG, database: DB_NAME })
    try {
      await migrateTo0031(conn)
      const applied = await appliedNames(conn)
      expect(applied[applied.length - 1]).toBe(STOP_AT)
      expect(applied).not.toContain(FKS_MIGRATION)

      // 0031 时 settlement_vouchers 上没有任何 batchId 外键（错误外键尚未建立）
      const [fkRows] = await conn.query(
        `SELECT CONSTRAINT_NAME
           FROM information_schema.KEY_COLUMN_USAGE
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'settlement_vouchers'
            AND COLUMN_NAME = 'batchId' AND REFERENCED_TABLE_NAME IS NOT NULL`
      )
      expect(fkRows as unknown[]).toHaveLength(0)

      // 历史数据：一张应收单 + 两张 receipt_funding 凭证（batchId = receiptId）
      await conn.query(
        `INSERT INTO managers (id, username, name, teamName, status)
         VALUES ('mgr-legacy', 'user-mgr-legacy', '历史队', '金卢比-legacy', 'active')`
      )
      receiptId = 'rcp_legacy_1'
      await conn.query(
        `INSERT INTO platform_receipts
          (id, receiptNo, managerId, managerNameSnapshot, teamName, periodStart, periodEnd,
           periodKey, idempotencyKey, status)
         VALUES (?, 'SK202611010001', 'mgr-legacy', '历史队', '金卢比-legacy',
                 '2026-11-01', '2026-11-30', '2026-11-01_2026-11-30',
                 'receipt:mgr-legacy:2026-11-01:2026-11-30', 'unregistered')`,
        [receiptId]
      )
      seededVouchers = [
        {
          id: 'v-legacy-1',
          scope: 'receipt_funding',
          batchId: receiptId,
          fileHash: createHash('sha256').update('legacy-proof-1').digest('hex'),
        },
        {
          id: 'v-legacy-2',
          scope: 'receipt_funding',
          batchId: receiptId,
          fileHash: createHash('sha256').update('legacy-proof-2').digest('hex'),
        },
      ]
      for (const voucher of seededVouchers) {
        await conn.query(
          `INSERT INTO settlement_vouchers
            (id, scope, batchId, itemId, fileUrl, storageKey, fileHash, fileName, mime, size, uploadedBy)
           VALUES (?, ?, ?, '', ?, ?, ?, '历史收款凭证.png', 'image/png', 16, 'mgr-legacy')`,
          [
            voucher.id,
            voucher.scope,
            voucher.batchId,
            `/api/platform-receipts/${receiptId}/vouchers/${voucher.id}/file`,
            `legacy-${voucher.id}.png`,
            voucher.fileHash,
          ]
        )
      }
    } finally {
      await conn.end()
    }

    // 全量迁移：起点③不应触发伪孤儿检查
    runKnex(['migrate:latest'])

    process.env.DB_HOST = DB_CONFIG.host
    process.env.DB_PORT = String(DB_CONFIG.port)
    process.env.DB_USER = DB_CONFIG.user
    process.env.DB_PASSWORD = DB_CONFIG.password
    process.env.DB_NAME = DB_NAME
    process.env.NODE_ENV = 'test'

    const dbModule = await import('../../db.js')
    const svcModule = await import('../../services/PlatformReceiptService.js')
    ctx = { pool: dbModule.default, service: new svcModule.PlatformReceiptService() }
  }, 300_000)

  afterAll(async () => {
    if (ctx?.pool) await ctx.pool.end()
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('历史 receipt_funding 凭证 id/scope/batchId/fileHash 全部保留，且未新建 batchId 外键', async () => {
    const preserved = await rows<{ id: string; scope: string; batchId: string; fileHash: string }>(
      `SELECT id, scope, batchId, fileHash
         FROM settlement_vouchers
        WHERE scope = 'receipt_funding'
        ORDER BY id`
    )
    expect(preserved).toEqual(seededVouchers)

    const fkRows = await rows<{ CONSTRAINT_NAME: string }>(
      `SELECT CONSTRAINT_NAME
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'settlement_vouchers'
          AND COLUMN_NAME = 'batchId' AND REFERENCED_TABLE_NAME IS NOT NULL`
    )
    expect(fkRows).toHaveLength(0)

    const applied = await rows<{ name: string }>(
      'SELECT name FROM knex_migrations WHERE name IN (?, ?)',
      [FKS_MIGRATION, '20270101090000_repair_receipt_voucher_fk.ts']
    )
    expect(applied.map((row) => row.name).sort()).toEqual([
      FKS_MIGRATION,
      '20270101090000_repair_receipt_voucher_fk.ts',
    ])

    // 其他域外键照旧
    const fkNames = (
      await rows<{ CONSTRAINT_NAME: string }>(
        `SELECT CONSTRAINT_NAME
           FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'`
      )
    ).map((row) => row.CONSTRAINT_NAME)
    expect(fkNames).not.toContain(BAD_FK)
    expect(fkNames).toContain('fk_settlement_items_batchId')
    expect(fkNames).toContain('fk_commissions_orderId')
  })

  it('迁移后历史凭证仍可读回，并可继续上传新凭证', async () => {
    const detail = await ctx.service.getDetail(receiptId, admin)
    const vouchers = detail.vouchers as Array<Record<string, unknown>>
    expect(vouchers).toHaveLength(2)
    expect(vouchers.map((item) => String(item.id)).sort()).toEqual(['v-legacy-1', 'v-legacy-2'])

    const newHash = createHash('sha256').update('post-migration-proof').digest('hex')
    const uploaded = await ctx.service.uploadVoucher(
      receiptId,
      {
        storageKey: 'post-migration-proof.png',
        fileName: '迁移后收款凭证.png',
        mime: 'image/png',
        size: 24,
        fileHash: newHash,
      },
      admin
    )
    expect(uploaded.reused).toBe(false)
    const [row] = await rows<{ scope: string; batchId: string }>(
      'SELECT scope, batchId FROM settlement_vouchers WHERE id = ?',
      [String((uploaded.voucher as Record<string, unknown>).id)]
    )
    expect(row).toMatchObject({ scope: 'receipt_funding', batchId: receiptId })
  })
})
