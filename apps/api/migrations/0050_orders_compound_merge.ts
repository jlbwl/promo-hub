/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 复合码订单改为「180 秒内同客户（姓名 + 手机号）合并」。
 *
 * 原 0048 的 compoundDedupeKey 唯一索引用于「同账号 + 同产品 + 同选项」的
 * 落库幂等兜底；该口径会把不同客户误判为重复点击，已由下单侧的
 * 180 秒同客户窗口 + mergeInto 取代，因此移除唯一索引，避免残留写入再次拦截。
 *
 * 只删索引、保留列：历史 compoundDedupeKey 值留作追溯，新订单恒为 NULL。
 * 幂等：索引存在性先查 information_schema，重复执行不报错。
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
  if (await hasIndex(knex, TABLE, INDEX)) {
    await knex.schema.alterTable(TABLE, (table) => {
      table.dropUnique([COLUMN], INDEX)
    })
    console.log(`[migration 0050] 已移除 ${INDEX}`)
  } else {
    console.log(`[migration 0050] ${INDEX} 不存在，跳过删索引`)
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, TABLE, INDEX)) {
    console.log(`[migration 0050] ${INDEX} 已存在，跳过建索引`)
    return
  }
  await knex.schema.alterTable(TABLE, (table) => {
    table.unique([COLUMN], { indexName: INDEX })
  })
  console.log(`[migration 0050] 已恢复 ${INDEX}`)
}
