import type { Knex } from 'knex'

/**
 * 统一佣金分阶段结算表与 orders/commissions 的字符集排序规则。
 *
 * 0015 建表时继承了 MySQL 8 默认的 utf8mb4_0900_ai_ci，而存量业务表使用
 * utf8mb4_unicode_ci，cs.orderId = o.id 等关联会报 Illegal mix of collations。
 * 已执行过 0015 的环境通过本迁移修正，缺失或已一致的表自动跳过。
 */
const TABLES = [
  'commission_snapshots',
  'commission_settlements',
  'commission_settlement_operations',
  'commission_settlement_vouchers',
  'order_refunds',
] as const

async function tableCollation(knex: Knex, table: string): Promise<string | null> {
  const rows = (await knex('information_schema.tables')
    .select('TABLE_COLLATION')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)) as { TABLE_COLLATION?: string }[]
  return rows[0]?.TABLE_COLLATION || null
}

export async function up(knex: Knex): Promise<void> {
  const target = await tableCollation(knex, 'orders')
  if (!target) return
  if (!/^utf8mb4_[a-z0-9_]+$/.test(target)) {
    throw new Error(`orders 表排序规则不是 utf8mb4：${target}`)
  }

  for (const table of TABLES) {
    const current = await tableCollation(knex, table)
    if (!current || current === target) continue

    await knex.raw(`ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE ${target}`, [table])
  }
}

export async function down(): Promise<void> {
  // 仅修正排序规则；回滚时保持与存量业务表一致，无需恢复 MySQL 默认值
}
