import type { Knex } from 'knex'

/**
 * 每日收单「已收单」标记（独立表，不动 orders 既有结构）。
 *
 * - 标记粒度为订单明细逐条，orderId 唯一，标记/取消即插入/删除一行；
 * - 记录标记管理员与标记时间，便于追溯；
 * - 读取时与 orders LEFT JOIN 一次取回，不产生 N+1 查询。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */
const TABLE = 'daily_order_receipts'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) return

  await knex.schema.createTable(TABLE, (table) => {
    table.string('orderId', 100).primary()
    table.string('markedBy', 100).notNullable().defaultTo('')
    table.string('markedByName', 200).notNullable().defaultTo('')
    table.datetime('markedAt').notNullable().defaultTo(knex.fn.now())
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
}
