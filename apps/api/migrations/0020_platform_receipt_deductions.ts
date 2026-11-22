import type { Knex } from 'knex'

/**
 * 应收应缴口径升级：在 platform_receipts 上补充冲减拆解字段。
 *
 * 新口径：应缴 = 周期内合格订单推广费全额 − 已发生冲减。
 * - grossAmountCents：周期内合格订单（approved / pending_payment / settled）推广费全额；
 * - refundAmountCents：order_refunds 中这些订单实际已退款金额（source = manual / review_reject）；
 * - reversalAmountCents：commission_settlements.direction = -1 的冲正金额，
 *   仅计入「该订单没有 order_refunds 记录」的冲正，避免人工退款同时产生退款行与冲正行导致重复扣减；
 * - systemDueAmountCents = GREATEST(gross − refund − reversal, 0)，按订单分别下限为 0 后汇总。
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
  const columns: Array<[string, (table: Knex.AlterTableBuilder) => void]> = [
    [
      'grossAmountCents',
      (table) => {
        table.bigint('grossAmountCents').notNullable().defaultTo(0)
      },
    ],
    [
      'refundAmountCents',
      (table) => {
        table.bigint('refundAmountCents').notNullable().defaultTo(0)
      },
    ],
    [
      'reversalAmountCents',
      (table) => {
        table.bigint('reversalAmountCents').notNullable().defaultTo(0)
      },
    ],
  ]

  for (const [column, addColumn] of columns) {
    if (!(await hasColumn(knex, RECEIPTS, column))) {
      await knex.schema.alterTable(RECEIPTS, addColumn)
    }
  }

  console.log(
    '[migration 0020] platform_receipts 已补充应缴拆解：gross / refund / reversal'
  )
}

export async function down(knex: Knex): Promise<void> {
  for (const column of ['grossAmountCents', 'refundAmountCents', 'reversalAmountCents']) {
    if (await hasColumn(knex, RECEIPTS, column)) {
      await knex.schema.alterTable(RECEIPTS, (table) => {
        table.dropColumn(column)
      })
    }
  }
}
