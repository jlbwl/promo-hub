import type { Knex } from 'knex'

/**
 * 经理结算与团队结算分线：标记批次资金模式。
 *
 * - manager_only：经理 → 平台交款，经理端不再登记向推广者打款；
 * - legacy_team_payout：历史批次（旧「线下批次」流程），经理端只读，管理端保留原操作。
 *
 * 幂等：按列存在性检查，重复执行不报错。
 */

const BATCHES = 'settlement_batches'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, BATCHES, 'settleMode'))) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.string('settleMode', 32).notNullable().defaultTo('legacy_team_payout')
    })
  }

  console.log('[migration 0024] settlement_batches 已补充 settleMode')
}

export async function down(knex: Knex): Promise<void> {
  if (await hasColumn(knex, BATCHES, 'settleMode')) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.dropColumn('settleMode')
    })
  }
}
