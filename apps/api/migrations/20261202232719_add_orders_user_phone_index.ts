import type { Knex } from 'knex'

/**
 * orders.userPhone 单列索引（3.9 / B-12）。
 *
 * 线上已有 idx_orders_userPhone_productId_status 复合索引，其最左列即 userPhone，
 * 可以覆盖大部分按手机号过滤的查询；补充单列索引用于只按手机号检索/统计的场景，
 * 让优化器在窄索引上完成扫描，避免回表读取 productId/status。
 *
 * 幂等：先查 information_schema，索引已存在时直接跳过。
 */

const TABLE = 'orders'
const INDEX = 'idx_orders_user_phone'

async function hasIndex(knex: Knex): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: TABLE, INDEX_NAME: INDEX })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasIndex(knex)) return
  await knex.schema.alterTable(TABLE, (table) => {
    table.index(['userPhone'], INDEX)
  })
}

export async function down(knex: Knex): Promise<void> {
  if (!(await hasIndex(knex))) return
  await knex.schema.alterTable(TABLE, (table) => {
    table.dropIndex(['userPhone'], INDEX)
  })
}
