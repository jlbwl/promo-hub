/* eslint-disable no-console -- 迁移脚本需要输出执行结果 */
import type { Knex } from 'knex'

/**
 * 结算中心「对账」状态（未对账角标的数据来源）。
 *
 * 口径：
 * - 对账与已读彻底分离：reconciledAt 只表示「这笔钱已查收确认」，
 *   isRead 仍表示「这条消息是否看过」，互不覆盖，历史已读数据不受影响；
 * - 整批对账：同批次（batchType + batchNo）内所有行写同一个 reconciledAt；
 * - reconciledBy：操作人（用户端写用户昵称/手机号），便于追溯；
 * - 系统通知（type=system / batchType=system）不参与对账，保持 NULL。
 *
 * 索引：
 * - (userId, reconciledAt)：未对账批次数只扫本人未对账行。
 *
 * 幂等：列/索引存在即跳过；down 不执行（仓库禁用 migrate:down）。
 */

const TABLE = 'notifications'
const RECONCILED_AT = 'reconciledAt'
const RECONCILED_BY = 'reconciledBy'
const INDEX = 'idx_notifications_user_reconcile'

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
  if (!(await hasColumn(knex, TABLE, RECONCILED_AT))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${RECONCILED_AT}\` DATETIME NULL AFTER \`amountCents\``
    )
    console.log(`[migration 20261221160000] ${TABLE}.${RECONCILED_AT} 已添加（可空，无默认值）`)
  } else {
    console.log(`[migration 20261221160000] ${TABLE}.${RECONCILED_AT} 已存在，跳过`)
  }

  if (!(await hasColumn(knex, TABLE, RECONCILED_BY))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${RECONCILED_BY}\` VARCHAR(100) NULL AFTER \`${RECONCILED_AT}\``
    )
    console.log(`[migration 20261221160000] ${TABLE}.${RECONCILED_BY} 已添加（可空，无默认值）`)
  } else {
    console.log(`[migration 20261221160000] ${TABLE}.${RECONCILED_BY} 已存在，跳过`)
  }

  if (!(await hasIndex(knex, TABLE, INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['userId', 'reconciledAt'], INDEX)
    })
    console.log(`[migration 20261221160000] 索引 ${INDEX} 已创建`)
  } else {
    console.log(`[migration 20261221160000] 索引 ${INDEX} 已存在，跳过`)
  }
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），保留对账记录便于追溯
  console.log('[migration 20261221160000] down 不执行任何操作（禁止 migrate:down）')
}
