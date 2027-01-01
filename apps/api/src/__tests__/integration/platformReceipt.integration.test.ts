/**
 * 应收单 / 应收凭证真实库集成测试（DB-05、DB-06、DB-09 ~ DB-13）。
 *
 * 默认跳过，启用方式：
 *   RUN_DB_INTEGRATION=1 npx vitest run apps/api/src/__tests__/integration/platformReceipt.integration.test.ts
 *
 * 连接只指向本地独立临时库（TEST_DB_* 可覆盖），测试开始前重建库并跑全量迁移，
 * 结束后删库；不会读取或写入任何生产连接。
 *
 * 覆盖起点：①空库全量迁移（DB-05、DB-06）后，在同一库验证应收周期并发与凭证归属
 * （DB-09 ~ DB-13）。起点②③分别见 settlementVoucherFkRepair.integration.test.ts
 * 与 settlementVoucherFkLegacy.integration.test.ts。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql, { type Pool } from 'mysql2/promise'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..', '..', '..')
const API_DIR = join(ROOT, 'apps', 'api')

const ENABLED = process.env.RUN_DB_INTEGRATION === '1'
const describeDb = ENABLED ? describe : describe.skip

const DB_NAME = process.env.TEST_RECEIPT_DB_NAME || 'promo_hub_receipt_integration_test'
if (!/^[a-z0-9_]+$/.test(DB_NAME)) {
  throw new Error(`TEST_RECEIPT_DB_NAME 只允许小写字母、数字和下划线：${DB_NAME}`)
}

const DB_CONFIG = {
  host: process.env.TEST_DB_HOST || '127.0.0.1',
  port: Number(process.env.TEST_DB_PORT || 3306),
  user: process.env.TEST_DB_USER || 'root',
  password: process.env.TEST_DB_PASSWORD || '',
}

type ReceiptService = InstanceType<
  typeof import('../../services/PlatformReceiptService.js').PlatformReceiptService
>

interface Ctx {
  pool: Pool
  service: ReceiptService
  insertSettlementVoucher: typeof import('../../data/settlement.js').insertSettlementVoucher
  readSettlementVoucher: typeof import('../../data/settlement.js').readSettlementVoucher
}

let ctx!: Ctx
let voucherDir = ''

const admin = { id: 'admin-int-receipt', role: 'admin' as const, name: '集成测试管理员' }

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

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const [result] = await ctx.pool.query(sql, params)
  return result as T[]
}

async function insertManager(id: string, name: string, teamName: string): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO managers (id, username, name, teamName, status) VALUES (?, ?, ?, ?, 'active')`,
    [id, `user-${id}`, name, teamName]
  )
}

async function insertOrder(params: {
  id: string
  managerId: string
  channelPriceCents: number
  reviewedAt: string
}): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO orders
      (id, managerId, productName, productPrice, channelPriceCents, userName, userPhone, teamName,
       fundAccount, status, deleted, reviewedAt)
     VALUES (?, ?, '集成测试产品', ?, ?, '测试用户', '13800000000', '集成测试团队', '6222000000000000',
             'approved', 0, ?)`,
    [
      params.id,
      params.managerId,
      params.channelPriceCents / 100,
      params.channelPriceCents,
      params.reviewedAt,
    ]
  )
}

async function receiptCount(managerId: string): Promise<number> {
  const [row] = await rows<{ total: number | string }>(
    'SELECT COUNT(1) AS total FROM platform_receipts WHERE managerId = ?',
    [managerId]
  )
  return Number(row?.total) || 0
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

function receiptOf(result: Record<string, unknown>): Record<string, unknown> {
  return result.receipt as Record<string, unknown>
}

describeDb('应收单真实库集成测试（空库全量迁移起点）', () => {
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
    const svcModule = await import('../../services/PlatformReceiptService.js')
    const settlementModule = await import('../../data/settlement.js')

    ctx = {
      pool: dbModule.default,
      service: new svcModule.PlatformReceiptService(),
      insertSettlementVoucher: settlementModule.insertSettlementVoucher,
      readSettlementVoucher: settlementModule.readSettlementVoucher,
    }

    voucherDir = mkdtempSync(join(tmpdir(), 'receipt-voucher-int-'))
  }, 240_000)

  afterAll(async () => {
    if (ctx?.pool) await ctx.pool.end()
    if (voucherDir) rmSync(voucherDir, { recursive: true, force: true })
    const conn = await mysql.createConnection(DB_CONFIG)
    await conn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``)
    await conn.end()
  })

  it('DB-05 空库全量迁移后可建应收单，并按 receipt_funding 真实上传凭证、详情可读回', async () => {
    await insertManager('mgr-receipt-1', '一队', '金卢比22')
    await insertManager('mgr-receipt-2', '二队', '金卢比23')
    await insertOrder({
      id: 'ord-receipt-1',
      managerId: 'mgr-receipt-1',
      channelPriceCents: 1990,
      reviewedAt: '2026-11-10 10:00:00',
    })

    const created = await ctx.service.ensureReceipt(
      { managerId: 'mgr-receipt-1', periodStart: '2026-11-01', periodEnd: '2026-11-30' },
      admin
    )
    expect(created.replayed).toBe(false)
    const receipt = receiptOf(created)
    expect(Number(receipt.dueAmountCents)).toBe(1990)
    expect(Number(receipt.orderCount)).toBe(1)
    expect(receipt.status).toBe('unregistered')

    // 真实上传：落一份真实文件、算真实 sha256，走真实服务（物理存储由 controller 的 multer 负责）
    const sourcePath = join(voucherDir, 'source-proof.png')
    writeFileSync(sourcePath, Buffer.from('receipt-proof-bytes-2026-11'))
    const storagePath = join(voucherDir, 'stored-proof.png')
    copyFileSync(sourcePath, storagePath)
    const fileHash = createHash('sha256').update(readFileSync(sourcePath)).digest('hex')

    const uploaded = await ctx.service.uploadVoucher(
      String(receipt.id),
      {
        storageKey: basename(storagePath),
        fileName: '收款凭证.png',
        mime: 'image/png',
        size: statSync(storagePath).size,
        fileHash,
      },
      admin
    )
    expect(uploaded.reused).toBe(false)
    const voucher = uploaded.voucher as Record<string, unknown>
    expect(voucher.scope).toBe('receipt_funding')

    const [voucherRow] = await rows<{ scope: string; batchId: string; fileHash: string }>(
      'SELECT scope, batchId, fileHash FROM settlement_vouchers WHERE id = ?',
      [String(voucher.id)]
    )
    expect(voucherRow.scope).toBe('receipt_funding')
    expect(voucherRow.batchId).toBe(String(receipt.id))
    expect(voucherRow.fileHash).toBe(fileHash)

    const detail = await ctx.service.getDetail(String(receipt.id), admin)
    const detailVouchers = detail.vouchers as Array<Record<string, unknown>>
    expect(detailVouchers).toHaveLength(1)
    expect(detailVouchers[0]).toMatchObject({
      id: voucher.id,
      scope: 'receipt_funding',
      fileName: '收款凭证.png',
    })

    // 同文件重复上传：按 (scope, batchId, itemId, fileHash) 复用，不新增行
    const again = await ctx.service.uploadVoucher(
      String(receipt.id),
      {
        storageKey: basename(storagePath),
        fileName: '收款凭证.png',
        mime: 'image/png',
        size: statSync(storagePath).size,
        fileHash,
      },
      admin
    )
    expect(again.reused).toBe(true)
    expect(String((again.voucher as Record<string, unknown>).id)).toBe(String(voucher.id))

    // 鉴权下载：所属经理可下载，其他经理 403
    const download = await ctx.service.getVoucherForDownload(String(voucher.id), {
      id: 'mgr-receipt-1',
      role: 'manager',
      name: '一队',
    })
    expect(download.storageKey).toBe(basename(storagePath))
    expect(download.fileName).toBe('收款凭证.png')
    await expectRejected(
      ctx.service.getVoucherForDownload(String(voucher.id), {
        id: 'mgr-receipt-2',
        role: 'manager',
        name: '二队',
      }),
      403
    )
  })

  it('DB-06 information_schema 确认 batchId 多态外键不存在，其他外键仍在', async () => {
    const batchIdFks = await rows<{ CONSTRAINT_NAME: string; REFERENCED_TABLE_NAME: string }>(
      `SELECT CONSTRAINT_NAME, REFERENCED_TABLE_NAME
         FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'settlement_vouchers'
          AND COLUMN_NAME = 'batchId'
          AND REFERENCED_TABLE_NAME IS NOT NULL`
    )
    expect(batchIdFks).toEqual([])

    const fkNames = (
      await rows<{ CONSTRAINT_NAME: string }>(
        `SELECT CONSTRAINT_NAME
           FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'`
      )
    ).map((row) => row.CONSTRAINT_NAME)

    expect(fkNames).not.toContain('fk_settlement_vouchers_batchId')
    // 同一批迁移里其他外键不受影响
    for (const expected of [
      'fk_settlement_items_batchId',
      'fk_settlement_items_orderId',
      'fk_commissions_orderId',
      'fk_commissions_managerId',
      'fk_team_tail_settlements_sourceBatchId',
      'fk_ttsi_orderId',
      'fk_ttsa_teamSettlementId',
      'fk_cart_productId',
    ]) {
      expect(fkNames).toContain(expected)
    }

    // 多态列仍保留自己的索引（删外键不删索引）
    const indexNames = (
      await rows<{ INDEX_NAME: string }>(
        `SELECT DISTINCT INDEX_NAME
           FROM information_schema.STATISTICS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'settlement_vouchers'`
      )
    ).map((row) => row.INDEX_NAME)
    expect(indexNames).toContain('idx_settlement_vouchers_batch')
    expect(indexNames).toContain('uniq_settlement_vouchers_dedupe')
  })

  it('DB-09 不重叠周期可建单；首尾相接/交叉/包含/被包含全部 409 且库内无新增', async () => {
    await insertManager('mgr-overlap', '重叠队', '金卢比-overlap')

    const base = await ctx.service.ensureReceipt(
      { managerId: 'mgr-overlap', periodStart: '2026-01-01', periodEnd: '2026-01-31' },
      admin
    )
    expect(receiptOf(base).status).toBe('unregistered')

    // 不重叠（完全不接触）：成功
    await ctx.service.ensureReceipt(
      { managerId: 'mgr-overlap', periodStart: '2026-03-01', periodEnd: '2026-03-31' },
      admin
    )
    expect(await receiptCount('mgr-overlap')).toBe(2)

    const overlapping = [
      { label: '首尾相接', periodStart: '2026-01-31', periodEnd: '2026-02-28' },
      { label: '交叉', periodStart: '2026-01-20', periodEnd: '2026-02-10' },
      { label: '包含', periodStart: '2025-12-01', periodEnd: '2026-02-28' },
      { label: '被包含', periodStart: '2026-01-10', periodEnd: '2026-01-20' },
    ]
    for (const item of overlapping) {
      await expectRejected(
        ctx.service.ensureReceipt(
          {
            managerId: 'mgr-overlap',
            periodStart: item.periodStart,
            periodEnd: item.periodEnd,
          },
          admin
        ),
        409,
        'RECEIPT_PERIOD_OVERLAP'
      )
      expect(await receiptCount('mgr-overlap')).toBe(2)
    }
  })

  it('DB-10 同经理 8 个不同但重叠周期并发：仅 1 个成功，其余 409，无 500/死锁/部分插入', async () => {
    await insertManager('mgr-concurrent', '并发队', '金卢比-concurrent')
    const periods = Array.from({ length: 8 }, (_, index) => ({
      // 8 个周期互不相同，但都覆盖 2026-05-08 ~ 2026-06-20 这段区间，两两重叠
      periodStart: `2026-05-0${index + 1}`,
      periodEnd: `2026-06-2${index}`,
    }))

    const results = await Promise.allSettled(
      periods.map((period) =>
        ctx.service.ensureReceipt(
          { managerId: 'mgr-concurrent', ...period },
          admin
        )
      )
    )

    const fulfilled = results.filter((item) => item.status === 'fulfilled')
    const rejected = results.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected'
    )
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(7)

    for (const item of rejected) {
      const err = item.reason as {
        statusCode?: number
        details?: { reason?: string }
        message?: string
      }
      // 不允许 500 / 死锁 / 锁等待超时穿透到调用方
      expect(err.statusCode).toBe(409)
      expect(err.details?.reason).toBe('RECEIPT_PERIOD_OVERLAP')
      expect(String(err.message || '')).not.toMatch(/DEADLOCK|Lock wait timeout/i)
    }
    expect(await receiptCount('mgr-concurrent')).toBe(1)
  })

  it('DB-11 同经理同精确周期并发：全部返回同一应收单 ID，库内仅一行', async () => {
    await insertManager('mgr-exact', '精确队', '金卢比-exact')

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        ctx.service.ensureReceipt(
          { managerId: 'mgr-exact', periodStart: '2026-08-01', periodEnd: '2026-08-31' },
          admin
        )
      )
    )

    const ids = results.map((item) => {
      expect(item.status).toBe('fulfilled')
      const value = (item as PromiseFulfilledResult<Record<string, unknown>>).value
      return String(receiptOf(value).id)
    })
    expect(new Set(ids).size).toBe(1)
    expect(await receiptCount('mgr-exact')).toBe(1)
  })

  it('DB-12 不同经理相同周期互不影响，各自建单成功', async () => {
    await insertManager('mgr-p1', '甲队', '金卢比-p1')
    await insertManager('mgr-p2', '乙队', '金卢比-p2')

    const [first, second] = await Promise.all([
      ctx.service.ensureReceipt(
        { managerId: 'mgr-p1', periodStart: '2026-07-01', periodEnd: '2026-07-31' },
        admin
      ),
      ctx.service.ensureReceipt(
        { managerId: 'mgr-p2', periodStart: '2026-07-01', periodEnd: '2026-07-31' },
        admin
      ),
    ])

    expect(receiptOf(first).managerId).toBe('mgr-p1')
    expect(receiptOf(second).managerId).toBe('mgr-p2')
    expect(String(receiptOf(first).id)).not.toBe(String(receiptOf(second).id))
    expect(await receiptCount('mgr-p1')).toBe(1)
    expect(await receiptCount('mgr-p2')).toBe(1)
  })

  it('DB-13 普通 batch_funding 凭证不受影响，仍可写入并读回', async () => {
    await ctx.pool.query(
      `INSERT INTO settlement_batches (id, batchNo, managerId, managerNameSnapshot, status, idempotencyKey)
       VALUES ('bat-int-1', 'B20260101001', 'mgr-receipt-1', '一队', 'pending_funding', 'bat-int-1-key')`
    )
    const batchHash = createHash('sha256').update('batch-funding-bytes').digest('hex')
    const inserted = await ctx.insertSettlementVoucher({
      id: 'v-batch-int-1',
      scope: 'batch_funding',
      batchId: 'bat-int-1',
      itemId: '',
      fileUrl: '/api/settlement/vouchers/v-batch-int-1/file',
      storageKey: 'batch-proof.png',
      fileHash: batchHash,
      fileName: '批次交款凭证.png',
      mime: 'image/png',
      size: 12,
      uploadedBy: 'mgr-receipt-1',
    })
    expect(inserted.ok).toBe(true)

    const voucher = await ctx.readSettlementVoucher('v-batch-int-1')
    expect(voucher).toMatchObject({
      scope: 'batch_funding',
      batchId: 'bat-int-1',
      fileHash: batchHash,
    })
  })
})
