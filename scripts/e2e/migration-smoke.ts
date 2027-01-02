/**
 * 空库迁移冒烟：模拟 MySQL 8 默认排序规则（utf8mb4_0900_ai_ci）的全新数据库，
 * 执行全量迁移，并验证：
 *   1. 迁移全部成功（无 1267）；
 *   2. 业务表排序规则统一为 utf8mb4_unicode_ci；
 *   3. 关键跨表 JOIN 不出现 1267（Illegal mix of collations）；
 *   4. 生产式混合排序规则下重放渠道快照回填，不出现 1267。
 *
 * 运行：pnpm test:migration-smoke
 * 前置：本地 root@127.0.0.1:3306 免密；只创建/删除 promo_hub_migration_smoke，零生产风险。
 * 说明：本脚本不触碰任何现有库，也不修改历史迁移。
 */
import { spawnSync } from 'child_process'
import { createRequire } from 'module'
import { join } from 'path'
import { pathToFileURL } from 'url'

const ROOT_DIR = join(__dirname, '..', '..')
const API_DIR = join(ROOT_DIR, 'apps', 'api')
const SMOKE_DB_NAME = 'promo_hub_migration_smoke'

const apiRequire = createRequire(pathToFileURL(join(API_DIR, 'package.json')))

const DB_ENV: Record<string, string> = {
  DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
  DB_PORT: process.env.TEST_DB_PORT || '3306',
  DB_USER: process.env.TEST_DB_USER || 'root',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? '',
  DB_NAME: SMOKE_DB_NAME,
}

interface MinimalConnection {
  query: (sql: string, params?: unknown[]) => Promise<unknown>
  end: () => Promise<unknown>
}

interface TableStatusRow {
  TABLE_NAME: string
  TABLE_COLLATION: string | null
}

/** 关键跨表 JOIN：只要排序规则不兼容，MySQL 在语句优化阶段就会报 1267（与数据量无关） */
const JOIN_CHECKS: Array<{ name: string; sql: string }> = [
  {
    name: 'orders ↔ daily_order_receipts',
    sql: 'SELECT o.id FROM orders o JOIN daily_order_receipts r ON r.orderId = o.id LIMIT 1',
  },
  {
    name: 'orders ↔ settlement_items',
    sql: 'SELECT o.id FROM orders o JOIN settlement_items si ON si.orderId = o.id LIMIT 1',
  },
  {
    name: 'orders ↔ team_tail_settlement_items',
    sql: 'SELECT o.id FROM orders o JOIN team_tail_settlement_items ti ON ti.orderId = o.id LIMIT 1',
  },
  {
    name: 'settlement_batches ↔ settlement_items',
    sql: 'SELECT b.id FROM settlement_batches b JOIN settlement_items si ON si.batchId = b.id LIMIT 1',
  },
  {
    name: 'team_tail_settlements ↔ carryover_links',
    sql: 'SELECT s.id FROM team_tail_settlements s JOIN team_tail_settlement_carryover_links l ON l.targetSettlementId = s.id LIMIT 1',
  },
  {
    name: 'users ↔ invite_code',
    sql: 'SELECT u.id FROM users u JOIN invite_code c ON c.userId = u.id LIMIT 1',
  },
  {
    name: 'users ↔ invite_relation',
    sql: 'SELECT u.id FROM users u JOIN invite_relation r ON r.inviterId = u.id LIMIT 1',
  },
  {
    name: 'users ↔ user_verification',
    sql: 'SELECT u.id FROM users u JOIN user_verification v ON v.userId = u.id LIMIT 1',
  },
  {
    name: 'invite_level ↔ user_level',
    sql: 'SELECT l.levelCode FROM invite_level l JOIN user_level ul ON ul.currentLevelCode = l.levelCode LIMIT 1',
  },
  {
    name: 'user_wallet ↔ wallet_record',
    sql: 'SELECT w.userId FROM user_wallet w JOIN wallet_record r ON r.userId = w.userId LIMIT 1',
  },
  {
    name: 'withdraw_batch ↔ withdraw_apply',
    sql: 'SELECT b.id FROM withdraw_batch b JOIN withdraw_apply a ON a.batchId = b.id LIMIT 1',
  },
]

async function run(): Promise<void> {
  const mysql = apiRequire('mysql2/promise') as {
    createConnection: (options: Record<string, unknown>) => Promise<MinimalConnection>
  }

  const admin = await mysql.createConnection({
    host: DB_ENV.DB_HOST,
    port: Number(DB_ENV.DB_PORT),
    user: DB_ENV.DB_USER,
    password: DB_ENV.DB_PASSWORD,
  })

  try {
    const [[server]] = (await admin.query(
      'SELECT @@character_set_server AS charset, @@collation_server AS collation'
    )) as unknown as [Array<{ charset: string; collation: string }>]
    console.log(`[migration-smoke] 服务器默认：${server.charset} / ${server.collation}`)

    // 故意不指定 COLLATE，复现新环境继承服务器默认排序规则的场景
    await admin.query(`DROP DATABASE IF EXISTS \`${SMOKE_DB_NAME}\``)
    await admin.query(`CREATE DATABASE \`${SMOKE_DB_NAME}\` CHARACTER SET utf8mb4`)
    await admin.query(`USE \`${SMOKE_DB_NAME}\``)
    console.log(`[migration-smoke] 已创建空库 ${SMOKE_DB_NAME}（未指定 COLLATE）`)

    const knexBin = join(API_DIR, 'node_modules', '.bin', 'knex')
    const runMigrations = (scene: string): void => {
      const migrate = spawnSync(knexBin, ['migrate:latest'], {
        cwd: API_DIR,
        stdio: 'inherit',
        env: { ...process.env, ...DB_ENV },
      })
      if (migrate.error) throw migrate.error
      if (migrate.status !== 0) {
        throw new Error(`${scene}：knex migrate:latest 失败，退出码 ${migrate.status}`)
      }
    }
    runMigrations('空库全量迁移')

    const smoke = await mysql.createConnection({
      host: DB_ENV.DB_HOST,
      port: Number(DB_ENV.DB_PORT),
      user: DB_ENV.DB_USER,
      password: DB_ENV.DB_PASSWORD,
      database: SMOKE_DB_NAME,
    })

    try {
      const tables = (await smoke.query(
        `SELECT TABLE_NAME, TABLE_COLLATION
           FROM information_schema.tables
          WHERE TABLE_SCHEMA = ?
            AND TABLE_NAME NOT LIKE 'knex_%'
          ORDER BY TABLE_NAME`,
        [SMOKE_DB_NAME]
      )) as unknown as [TableStatusRow[]]

      const mismatched = tables[0].filter((row) => row.TABLE_COLLATION !== 'utf8mb4_unicode_ci')
      if (mismatched.length > 0) {
        throw new Error(
          `业务表排序规则不一致：${mismatched
            .map((row) => `${row.TABLE_NAME}=${row.TABLE_COLLATION}`)
            .join(', ')}`
        )
      }
      console.log(`[migration-smoke] ${tables[0].length} 张业务表排序规则均为 utf8mb4_unicode_ci`)

      for (const check of JOIN_CHECKS) {
        try {
          await smoke.query(check.sql)
          console.log(`[migration-smoke] JOIN 通过：${check.name}`)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('1267') || message.includes('Illegal mix of collations')) {
            throw new Error(`JOIN 出现 1267：${check.name} -> ${message}`)
          }
          throw error
        }
      }

      // 复现生产结构：应收域整表为 0900_ai_ci，managers / publisher_profiles 为 unicode_ci。
      // 整表转换同时覆盖 managerId JOIN 与 managerNameSnapshot 赋值，不能只改名称列。
      const snapshotMigration = '20270102094500_publisher_channel_snapshot_backfill.ts'
      for (const table of ['platform_receipts', 'platform_receipt_adjustments']) {
        await smoke.query(
          `ALTER TABLE ${table} CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`
        )
      }
      await smoke.query('DELETE FROM knex_migrations WHERE name = ?', [snapshotMigration])
      runMigrations('0900_ai_ci / unicode_ci 混合排序规则迁移回放')

      const remaining = (await smoke.query(
        `SELECT TABLE_NAME, COLUMN_NAME, COLLATION_NAME
           FROM information_schema.columns
          WHERE TABLE_SCHEMA = ?
            AND TABLE_NAME IN ('platform_receipts', 'platform_receipt_adjustments')
            AND COLLATION_NAME IS NOT NULL
            AND COLLATION_NAME <> 'utf8mb4_unicode_ci'`,
        [SMOKE_DB_NAME]
      )) as unknown as [Array<{ TABLE_NAME: string; COLUMN_NAME: string; COLLATION_NAME: string }>]
      if (remaining[0].length > 0) {
        throw new Error(`应收域仍有混合排序规则列：${JSON.stringify(remaining[0])}`)
      }
      console.log('[migration-smoke] 混合排序规则下的应收表关联及渠道快照回填通过')
    } finally {
      await smoke.end()
    }

    console.log('[migration-smoke] 空库迁移冒烟通过')
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS \`${SMOKE_DB_NAME}\``)
    await admin.end()
  }
}

run().catch((error) => {
  console.error('[migration-smoke]', error)
  process.exit(1)
})
