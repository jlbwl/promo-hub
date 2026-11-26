/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：存量表增量字段。
 *
 * commission_snapshots 增补价格引擎所需快照（schemaVersion 2 起写入）：
 * 基础预付比例、等级加点、特殊加点、等级快照与预付冻结标记。
 * 历史快照不回填，读取时缺省按「基础比例 + 无加点」处理，与旧口径一致。
 * customers.cardFingerprint 用于收款卡查重与提现账户核对，空串表示尚未计算。
 * products.minLevelCode 为阶段 2 商品等级门槛预留，默认青铜即不限制。
 */

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, index: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: index })
    .limit(1)
  return rows.length > 0
}

const SNAPSHOT_COLUMNS = [
  'basePrepayRatio',
  'levelBonusPoints',
  'specialBonusPoints',
  'levelCodeSnapshot',
  'prepayFrozenSnapshot',
]

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, 'commission_snapshots', 'basePrepayRatio'))) {
    await knex.schema.alterTable('commission_snapshots', (table) => {
      table.decimal('basePrepayRatio', 5, 2).nullable()
    })
    console.log('[migration 0041] 新增 commission_snapshots.basePrepayRatio')
  }
  if (!(await hasColumn(knex, 'commission_snapshots', 'levelBonusPoints'))) {
    await knex.schema.alterTable('commission_snapshots', (table) => {
      table.integer('levelBonusPoints').notNullable().defaultTo(0)
    })
    console.log('[migration 0041] 新增 commission_snapshots.levelBonusPoints')
  }
  if (!(await hasColumn(knex, 'commission_snapshots', 'specialBonusPoints'))) {
    await knex.schema.alterTable('commission_snapshots', (table) => {
      table.integer('specialBonusPoints').notNullable().defaultTo(0)
    })
    console.log('[migration 0041] 新增 commission_snapshots.specialBonusPoints')
  }
  if (!(await hasColumn(knex, 'commission_snapshots', 'levelCodeSnapshot'))) {
    await knex.schema.alterTable('commission_snapshots', (table) => {
      table.string('levelCodeSnapshot', 32).notNullable().defaultTo('')
    })
    console.log('[migration 0041] 新增 commission_snapshots.levelCodeSnapshot')
  }
  if (!(await hasColumn(knex, 'commission_snapshots', 'prepayFrozenSnapshot'))) {
    await knex.schema.alterTable('commission_snapshots', (table) => {
      table.boolean('prepayFrozenSnapshot').notNullable().defaultTo(false)
    })
    console.log('[migration 0041] 新增 commission_snapshots.prepayFrozenSnapshot')
  }

  if (!(await hasColumn(knex, 'customers', 'cardFingerprint'))) {
    await knex.schema.alterTable('customers', (table) => {
      table.string('cardFingerprint', 64).notNullable().defaultTo('')
    })
    console.log('[migration 0041] 新增 customers.cardFingerprint')
  }
  if (!(await hasIndex(knex, 'customers', 'idx_customers_card_fp'))) {
    await knex.schema.alterTable('customers', (table) => {
      table.index(['cardFingerprint'], 'idx_customers_card_fp')
    })
    console.log('[migration 0041] 新增索引 customers.idx_customers_card_fp')
  }

  if (!(await hasColumn(knex, 'products', 'minLevelCode'))) {
    await knex.schema.alterTable('products', (table) => {
      table.string('minLevelCode', 32).notNullable().defaultTo('bronze')
    })
    console.log('[migration 0041] 新增 products.minLevelCode')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, 'customers', 'idx_customers_card_fp')) {
    await knex.schema.alterTable('customers', (table) => {
      table.dropIndex(['cardFingerprint'], 'idx_customers_card_fp')
    })
    console.log('[migration 0041] 回滚索引 customers.idx_customers_card_fp')
  }
  for (const column of ['cardFingerprint']) {
    if (await hasColumn(knex, 'customers', column)) {
      await knex.schema.alterTable('customers', (table) => table.dropColumn(column))
      console.log(`[migration 0041] 回滚 customers.${column}`)
    }
  }
  if (await hasColumn(knex, 'products', 'minLevelCode')) {
    await knex.schema.alterTable('products', (table) => table.dropColumn('minLevelCode'))
    console.log('[migration 0041] 回滚 products.minLevelCode')
  }
  for (const column of SNAPSHOT_COLUMNS) {
    if (await hasColumn(knex, 'commission_snapshots', column)) {
      await knex.schema.alterTable('commission_snapshots', (table) => table.dropColumn(column))
      console.log(`[migration 0041] 回滚 commission_snapshots.${column}`)
    }
  }
}