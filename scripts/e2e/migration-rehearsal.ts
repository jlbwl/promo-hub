/**
 * 迁移演练：在临时库上回放「生产脱敏快照 + 待执行的迁移」，验证迁移可以在接近真实数据的环境里跑通。
 *
 * 用法：
 *   SNAPSHOT_SQL=/path/to/prod-sanitized.sql pnpm test:migration-rehearsal
 *   pnpm test:migration-rehearsal /path/to/prod-sanitized.sql
 *
 * 安全约束：
 *   - 只允许连接本机测试库（TEST_DB_HOST 默认 127.0.0.1）；确需远程测试机时显式设置
 *     ALLOW_REMOTE_REHEARSAL=1。
 *   - 只会创建/删除 `promo_hub_rehearsal_<时间戳>` 临时库，不会写入快照来源库。
 *   - 快照必须是脱敏后的导出（手机号/密码/密钥等不得为生产原值），且不要带 CREATE DATABASE / USE。
 *
 * 生成快照的参考命令（在受控环境执行，产物不得进入仓库）：
 *   mysqldump --single-transaction --no-tablespaces --skip-add-drop-table \
 *     --no-create-db --set-gtid-purged=OFF promo_hub > prod-snapshot.sql
 *   随后按脱敏规则处理敏感列，再传入本脚本。
 */
import { spawnSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { createRequire } from 'module'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'

const ROOT_DIR = join(__dirname, '..', '..')
const API_DIR = join(ROOT_DIR, 'apps', 'api')
const SNAPSHOT_SQL = process.argv[2] || process.env.SNAPSHOT_SQL || ''
const KEEP_REHEARSAL_DB = process.env.KEEP_REHEARSAL_DB === '1'

const DB_ENV: Record<string, string> = {
  DB_HOST: process.env.TEST_DB_HOST || '127.0.0.1',
  DB_PORT: process.env.TEST_DB_PORT || '3306',
  DB_USER: process.env.TEST_DB_USER || 'root',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? '',
}

interface MinimalAdmin {
  query: (sql: string, params?: unknown[]) => Promise<unknown>
  end: () => Promise<unknown>
}

interface MinimalConnection {
  query: (sql: string, params?: unknown[]) => Promise<unknown>
  end: () => Promise<unknown>
}

function assertLocalHost(host: string): void {
  const local = host === '127.0.0.1' || host === 'localhost' || host === '::1'
  if (!local && process.env.ALLOW_REMOTE_REHEARSAL !== '1') {
    throw new Error(
      `拒绝在非本机数据库（${host}）上演练。确需远程测试机请设置 ALLOW_REMOTE_REHEARSAL=1。`
    )
  }
}

async function run(): Promise<void> {
  if (!SNAPSHOT_SQL) {
    throw new Error('缺少快照文件：请传入参数或设置 SNAPSHOT_SQL=/path/to/prod-sanitized.sql')
  }
  const snapshotPath = resolve(SNAPSHOT_SQL)
  if (!existsSync(snapshotPath)) {
    throw new Error(`快照文件不存在：${snapshotPath}`)
  }

  assertLocalHost(DB_ENV.DB_HOST)

  const rehearsalDb = `promo_hub_rehearsal_${Date.now()}`
  const apiRequire = createRequire(pathToFileURL(join(API_DIR, 'package.json')))
  const mysql = apiRequire('mysql2/promise') as {
    createConnection: (options: Record<string, unknown>) => Promise<MinimalAdmin>
  }

  const admin = await mysql.createConnection({
    host: DB_ENV.DB_HOST,
    port: Number(DB_ENV.DB_PORT),
    user: DB_ENV.DB_USER,
    password: DB_ENV.DB_PASSWORD,
  })

  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${rehearsalDb}\``)
    await admin.query(
      `CREATE DATABASE \`${rehearsalDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
    console.log(`[migration-rehearsal] 已创建临时库 ${rehearsalDb}`)

    const snapshotSql = readFileSync(snapshotPath, 'utf8')
    const conn = (await mysql.createConnection({
      host: DB_ENV.DB_HOST,
      port: Number(DB_ENV.DB_PORT),
      user: DB_ENV.DB_USER,
      password: DB_ENV.DB_PASSWORD,
      database: rehearsalDb,
      multipleStatements: true,
      charset: 'utf8mb4',
    })) as MinimalConnection

    try {
      console.log(`[migration-rehearsal] 导入脱敏快照 ${snapshotPath}`)
      await conn.query(snapshotSql)
      const [[before]] = (await conn.query(
        `SELECT COUNT(*) AS total FROM information_schema.tables
          WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'knex_migrations'`,
        [rehearsalDb]
      )) as unknown as [Array<{ total: number }>]
      console.log(
        before.total > 0
          ? '[migration-rehearsal] 快照自带 knex_migrations，将按其中记录继续执行待迁移'
          : '[migration-rehearsal] 快照不含 knex_migrations，将从零执行全量迁移'
      )
    } finally {
      await conn.end()
    }

    const knexBin = join(API_DIR, 'node_modules', '.bin', 'knex')
    const migrate = spawnSync(knexBin, ['migrate:latest'], {
      cwd: API_DIR,
      stdio: 'inherit',
      env: { ...process.env, ...DB_ENV, DB_NAME: rehearsalDb },
    })
    if (migrate.error) throw migrate.error
    if (migrate.status !== 0) {
      throw new Error(`knex migrate:latest 在演练库失败，退出码 ${migrate.status}`)
    }

    const verify = (await mysql.createConnection({
      host: DB_ENV.DB_HOST,
      port: Number(DB_ENV.DB_PORT),
      user: DB_ENV.DB_USER,
      password: DB_ENV.DB_PASSWORD,
      database: rehearsalDb,
    })) as MinimalConnection
    try {
      const [rows] = (await verify.query(
        'SELECT name FROM knex_migrations ORDER BY id DESC LIMIT 5'
      )) as unknown as [Array<{ name: string }>]
      console.log('[migration-rehearsal] 最近执行的迁移：')
      for (const row of rows) console.log(`  - ${row.name}`)
    } finally {
      await verify.end()
    }

    console.log('[migration-rehearsal] 演练通过：快照 + 迁移可正常执行')
  } finally {
    if (KEEP_REHEARSAL_DB) {
      console.log(`[migration-rehearsal] 保留临时库 ${rehearsalDb}（KEEP_REHEARSAL_DB=1）`)
    } else {
      await admin.query(`DROP DATABASE IF EXISTS \`${rehearsalDb}\``)
      console.log(`[migration-rehearsal] 已删除临时库 ${rehearsalDb}`)
    }
    await admin.end()
  }
}

run().catch((error) => {
  console.error('[migration-rehearsal]', error)
  process.exit(1)
})
