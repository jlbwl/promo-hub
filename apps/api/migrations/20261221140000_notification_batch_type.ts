/* eslint-disable no-console -- 迁移脚本需要输出执行结果 */
import type { Knex } from 'knex'

/**
 * 通知批次类型与批次金额（预付批次 / 结算批次两条路径）。
 *
 * 口径：
 * - batchType：prepay=预付款打款批次（PAY...）；settlement=结算批次（ST...）；
 *   system=系统提示（如历史补记汇总，无批次）；
 * - amountCents：该条通知对应的资金金额（分），用于结算中心按批次汇总；
 * - 均可空：历史数据回填前、系统提示不存在金额时保持 NULL。
 *
 * 索引：
 * - (userId, batchType, batchNo, createdAt)：结算中心按类型/批次分组与排序只扫本人数据。
 *
 * 幂等：列/索引存在即跳过；down 不执行（仓库禁用 migrate:down）。
 */

const TABLE = 'notifications'
const BATCH_TYPE = 'batchType'
const AMOUNT = 'amountCents'
const INDEX = 'idx_notifications_user_batch_type'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, TABLE, BATCH_TYPE))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${BATCH_TYPE}\` VARCHAR(16) NULL AFTER \`batchNo\``
    )
    console.log(`[migration 20261221140000] ${TABLE}.${BATCH_TYPE} 已添加（可空，无默认值）`)
  } else {
    console.log(`[migration 20261221140000] ${TABLE}.${BATCH_TYPE} 已存在，跳过`)
  }

  if (!(await hasColumn(knex, TABLE, AMOUNT))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${AMOUNT}\` BIGINT NULL AFTER \`${BATCH_TYPE}\``
    )
    console.log(`[migration 20261221140000] ${TABLE}.${AMOUNT} 已添加（可空，无默认值）`)
  } else {
    console.log(`[migration 20261221140000] ${TABLE}.${AMOUNT} 已存在，跳过`)
  }

  if (!(await hasIndex(knex, TABLE, INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['userId', 'batchType', 'batchNo', 'createdAt'], INDEX)
    })
    console.log(`[migration 20261221140000] 索引 ${INDEX} 已创建`)
  } else {
    console.log(`[migration 20261221140000] 索引 ${INDEX} 已存在，跳过`)
  }
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），保留批次归属便于追溯
  console.log('[migration 20261221140000] down 不执行任何操作（禁止 migrate:down）')
}
