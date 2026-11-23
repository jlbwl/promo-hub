import type { Knex } from 'knex'

/**
 * 团队尾款结算调整单（P3）。
 *
 * - team_tail_settlements：补 adjustmentCents（累计调整额，分）；
 * - team_tail_settlement_adjustments：调整审计（前后净额、差额、原因、操作人）。
 *
 * 幂等：建列/建表/建索引前均检查 information_schema，重复执行不报错。
 */

const HEADERS = 'team_tail_settlements'
const ADJUSTMENTS = 'team_tail_settlement_adjustments'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, HEADERS)) {
    if (!(await hasColumn(knex, HEADERS, 'adjustmentCents'))) {
      await knex.raw(
        "ALTER TABLE `team_tail_settlements` ADD COLUMN `adjustmentCents` BIGINT NOT NULL DEFAULT 0 COMMENT '累计调整额（分），正数增加应付、负数减少应付'"
      )
    }
  }

  if (!(await hasTable(knex, ADJUSTMENTS))) {
    await knex.schema.createTable(ADJUSTMENTS, (table) => {
      table.string('id', 100).primary()
      table.string('teamSettlementId', 100).notNullable()
      table.bigint('beforeNetAmountCents').notNullable()
      table.bigint('afterNetAmountCents').notNullable()
      table.bigint('adjustAmountCents').notNullable()
      table.string('reason', 500).notNullable().defaultTo('')
      table.string('operatorId', 100).notNullable().defaultTo('')
      table.string('operatorName', 200).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.index(['teamSettlementId', 'createdAt'], 'idx_ttsa_settlement_created')
    })
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasTable(knex, ADJUSTMENTS)) {
    await knex.schema.dropTable(ADJUSTMENTS)
  }
  if (await hasTable(knex, HEADERS) && (await hasColumn(knex, HEADERS, 'adjustmentCents'))) {
    await knex.raw('ALTER TABLE `team_tail_settlements` DROP COLUMN `adjustmentCents`')
  }
}
