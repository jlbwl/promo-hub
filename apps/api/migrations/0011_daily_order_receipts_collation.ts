import type { Knex } from 'knex'

/**
 * 修正 daily_order_receipts 的字符集/排序规则。
 *
 * MySQL 8 默认建表使用 utf8mb4_0900_ai_ci，而 orders/users 为 utf8mb4_unicode_ci，
 * 两者 JOIN（r.orderId = o.id）会报 Illegal mix of collations。
 * 统一为 utf8mb4_unicode_ci，保证标记状态可与订单一次 JOIN 取回。
 */
const TABLE = 'daily_order_receipts'
const COLLATION = 'utf8mb4_unicode_ci'

async function tableCollation(knex: Knex): Promise<string | null> {
  const rows = (await knex('information_schema.tables')
    .select('TABLE_COLLATION')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: TABLE })
    .limit(1)) as { TABLE_COLLATION?: string }[]
  return rows[0]?.TABLE_COLLATION || null
}

export async function up(knex: Knex): Promise<void> {
  const current = await tableCollation(knex)
  if (!current || current === COLLATION) return

  await knex.raw(`ALTER TABLE ${TABLE} CONVERT TO CHARACTER SET utf8mb4 COLLATE ${COLLATION}`)
}

export async function down(): Promise<void> {
  // 仅修正排序规则；回滚时保持与业务表一致，无需恢复 MySQL 8 默认值
}
