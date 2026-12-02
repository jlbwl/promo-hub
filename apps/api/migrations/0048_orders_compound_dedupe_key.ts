/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 复合码订单落库幂等键（2.2）。
 *
 * 复合码订单（products.options[].compoundCode = true）不做四要素合并，dedupeKey 恒为 NULL，
 * 唯一索引无法兜底并发重复点击。这里新增独立列并建唯一索引：
 * - 有客户端 Idempotency-Key 时用 userId + productId + idempotencyKey 派生；
 * - 无键时用 userId + productId + optionLabel + 180 秒时间桶派生；
 * - 仅复合码订单写入，普通订单保持 NULL（MySQL 唯一索引允许多个 NULL）。
 *
 * 只加列与索引，不回填历史数据（历史复合码单无法可靠还原当时的时间桶）。
 * 幂等：列/索引存在性先查 information_schema，重复执行不报错。
 */

const TABLE = 'orders'
const COLUMN = 'compoundDedupeKey'
const INDEX = 'uniq_orders_compound_dedupe_key'

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` VARCHAR(64) NULL COMMENT '复合码订单幂等键：防止并发重复点击生成重复任务单'`
    )
    console.log('[migration 0048] orders 新增 compoundDedupeKey')
  } else {
    console.log('[migration 0048] orders.compoundDedupeKey 已存在，跳过加列')
  }

  if (!(await hasIndex(knex, TABLE, INDEX))) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.unique([COLUMN], { indexName: INDEX })
    })
    console.log('[migration 0048] orders 新增 uniq_orders_compound_dedupe_key')
  } else {
    console.log('[migration 0048] uniq_orders_compound_dedupe_key 已存在，跳过建索引')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, TABLE, INDEX)) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropUnique([COLUMN], INDEX)
    })
    console.log('[migration 0048] 已移除 uniq_orders_compound_dedupe_key')
  }
  if (await knex.schema.hasColumn(TABLE, COLUMN)) {
    await knex.raw(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``)
    console.log('[migration 0048] 已移除 orders.compoundDedupeKey')
  }
}
