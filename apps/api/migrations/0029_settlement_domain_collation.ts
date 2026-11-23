import type { Knex } from 'knex'

/**
 * 统一结算域表的字符集排序规则为 utf8mb4_unicode_ci。
 *
 * 背景：settlement_* / team_tail_* 建表时继承了 MySQL 8 默认的 utf8mb4_0900_ai_ci，
 * 而 orders / commission_snapshots / commission_settlements 为 utf8mb4_unicode_ci，
 * 预览 SQL 中 si.orderId = o.id、s.orderId = si.orderId 等关联会报
 * "Illegal mix of collations (1267)"，导致团队尾款预览接口 500。
 *
 * 口径：
 * - 结算域表整组转换，避免 batchId / itemId / orderId 跨表再次混用；
 * - 只改字符集排序规则，不改任何业务数据；
 * - 幂等：表不存在则跳过；列排序规则已全部一致则跳过；
 * - 数据库默认排序规则同步为 utf8mb4_unicode_ci（仅影响后续新建表，
 *   若当前账号无 ALTER DATABASE 权限则告警继续，不阻断表级修复）。
 */

const COLLATION = 'utf8mb4_unicode_ci'

const TABLES = [
  'settlement_batches',
  'settlement_items',
  'settlement_vouchers',
  'team_tail_settlements',
  'team_tail_settlement_items',
  'team_tail_settlement_adjustments',
  'team_tail_settlement_recalc_logs',
  'team_tail_settlement_deduction_logs',
] as const

async function tableCollation(knex: Knex, table: string): Promise<string | null> {
  const rows = (await knex('information_schema.tables')
    .select('TABLE_COLLATION')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)) as { TABLE_COLLATION?: string }[]
  return rows[0]?.TABLE_COLLATION || null
}

/** 返回该表中排序规则与本迁移目标不一致的字符列 */
async function mismatchedColumns(knex: Knex, table: string): Promise<string[]> {
  const rows = (await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .whereNotNull('COLLATION_NAME')
    .whereNot({ COLLATION_NAME: COLLATION })) as { COLUMN_NAME: string }[]
  return rows.map((row) => row.COLUMN_NAME)
}

export async function up(knex: Knex): Promise<void> {
  const done: string[] = []
  const skipped: string[] = []

  for (const table of TABLES) {
    if (!(await tableCollation(knex, table))) {
      skipped.push(`${table}(不存在)`)
      continue
    }
    const mismatched = await mismatchedColumns(knex, table)
    if (mismatched.length === 0) {
      skipped.push(`${table}(已一致)`)
      continue
    }

    await knex.raw(`ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE ${COLLATION}`, [table])
    const remaining = await mismatchedColumns(knex, table)
    if (remaining.length > 0) {
      throw new Error(`[migration 0029] ${table} 转换后仍有列排序规则不一致：${remaining.join(', ')}`)
    }
    done.push(table)
  }

  // 数据库默认排序规则：只影响后续新建表，风险仅为元数据变更
  try {
    const database = knex.client.database()
    if (database) {
      await knex.raw(`ALTER DATABASE ?? CHARACTER SET utf8mb4 COLLATE ${COLLATION}`, [database])
    }
  } catch (error) {
    console.warn(
      '[migration 0029] 修改数据库默认排序规则失败（表级转换已完成，不影响本次修复）：',
      error instanceof Error ? error.message : error
    )
  }

  console.log(
    `[migration 0029] 已转换：${done.length ? done.join(', ') : '无'}；跳过：${skipped.length ? skipped.join(', ') : '无'}`
  )
}

export async function down(): Promise<void> {
  // 仅修正排序规则：回滚会把结算域表重新变为 utf8mb4_0900_ai_ci 并再次触发 1267，
  // 因此不提供逆向转换（如需回滚请从迁移前快照恢复）。
}
