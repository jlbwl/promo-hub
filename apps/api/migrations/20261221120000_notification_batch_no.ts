/* eslint-disable no-console -- 迁移脚本需要输出执行结果 */
import type { Knex } from 'knex'

/**
 * 通知批次归属（用户端角标改为「未读批次数」）。
 *
 * 口径：
 * - batchNo = 订单所属结算批次号（settlement_batches.batchNo，形如 ST2026...），
 *   写入通知时按 orders.payoutBatchId 带出；
 * - 无批次的订单（历史线下结算/未入批）写入 NULL，计数时统一折叠为
 *   一个虚拟批次（'__NO_BATCH__'），保证角标不随消息条数忽大忽小；
 * - 可空列，不设默认值：历史 behavior 与未回填数据都可安全共存。
 *
 * 索引：
 * - (userId, isRead, batchNo)：未读批次计数 COUNT(DISTINCT ...) 只扫本人未读，
 *   且能覆盖 batchNo 列，避免回表。
 *
 * 幂等：列/索引存在即跳过；down 不执行（仓库禁用 migrate:down）。
 */

const TABLE = 'notifications'
const COLUMN = 'batchNo'
const INDEX = 'idx_notifications_user_unread_batch'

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
  if (!(await hasColumn(knex, TABLE, COLUMN))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` VARCHAR(64) NULL AFTER \`isRead\``
    )
    console.log(`[migration 20261221120000] ${TABLE}.${COLUMN} 已添加（可空，无默认值）`)
  } else {
    console.log(`[migration 20261221120000] ${TABLE}.${COLUMN} 已存在，跳过`)
  }

  if (!(await hasIndex(knex, TABLE, INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.index(['userId', 'isRead', 'batchNo'], INDEX)
    })
    console.log(`[migration 20261221120000] 索引 ${INDEX} 已创建`)
  } else {
    console.log(`[migration 20261221120000] 索引 ${INDEX} 已存在，跳过`)
  }
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），保留批次归属便于追溯
  console.log('[migration 20261221120000] down 不执行任何操作（禁止 migrate:down）')
}
