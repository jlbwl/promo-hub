import type { Knex } from 'knex'

/**
 * 批次「接收确认」闸门：记录平台确认接收人与时间。
 *
 * 用独立字段表达，不污染 pending_funding / funded / completed 等资金状态：
 * - receivedAt / receivedBy 为空：经理仍可撤销自己创建、且未登记付款的批次；
 * - 一旦平台确认接收，经理端撤销入口与后端撤销接口一同拒绝。
 *
 * 幂等：按列存在性检查，重复执行不报错。
 *
 * @deprecated 「接收确认」功能已下线（与「复核通过」重复），
 * 两列保留但不再读写；撤销锁定改由「登记付款 / 复核通过」后的批次状态表达。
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
  if (!(await hasColumn(knex, BATCHES, 'receivedAt'))) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.datetime('receivedAt').nullable()
    })
  }
  if (!(await hasColumn(knex, BATCHES, 'receivedBy'))) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.string('receivedBy', 100).notNullable().defaultTo('')
    })
  }

  console.log('[migration 0025] settlement_batches 已补充 receivedAt / receivedBy')
}

export async function down(knex: Knex): Promise<void> {
  if (await hasColumn(knex, BATCHES, 'receivedBy')) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.dropColumn('receivedBy')
    })
  }
  if (await hasColumn(knex, BATCHES, 'receivedAt')) {
    await knex.schema.alterTable(BATCHES, (table) => {
      table.dropColumn('receivedAt')
    })
  }
}
