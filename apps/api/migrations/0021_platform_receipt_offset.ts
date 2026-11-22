import type { Knex } from 'knex'

/**
 * 应收应缴口径补齐：抵扣（offset）冲减。
 *
 * 新口径：应缴 = 推广费全额 − 退款冲减 − 冲正冲减 − 抵扣冲减。
 * - offsetAmountCents：commission_settlements 中 direction = -1 且 offsetOrderId <> ''
 *   的抵扣冲正金额（平台以推广者欠款抵扣其应付佣金，等价于平台少收经理）；
 * - 与冲正拆开统计：offsetOrderId = '' 的负数流水仍计入 reversalAmountCents，
 *   避免同一笔负数流水既算冲正又算抵扣；
 * - 抵扣只按实际已发生的流水扣减，未发生不预扣。
 *
 * 幂等：按列存在性检查，重复执行不报错。
 */

const RECEIPTS = 'platform_receipts'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, RECEIPTS, 'offsetAmountCents'))) {
    await knex.schema.alterTable(RECEIPTS, (table) => {
      table.bigint('offsetAmountCents').notNullable().defaultTo(0)
    })
  }

  console.log('[migration 0021] platform_receipts 已补充应缴拆解：offset')
}

export async function down(knex: Knex): Promise<void> {
  if (await hasColumn(knex, RECEIPTS, 'offsetAmountCents')) {
    await knex.schema.alterTable(RECEIPTS, (table) => {
      table.dropColumn('offsetAmountCents')
    })
  }
}
