/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 复合码订单：订单级快照标记 + 180 秒窗口查询索引。
 *
 * 复合码选项（products.options[].compoundCode = true）一次点击可完成多个任务，
 * 下单不做四要素合并，dedupeKey 恒为 NULL；因此需要订单级 isCompoundCode
 * 供审核重单豁免与做单记录标签使用，并按「账号 + 产品 + 时间」建索引支撑
 * 180 秒窗口判重。
 *
 * 只加列与索引，不改历史数据；存量订单默认 0 保持原有行为。
 * 幂等：列/索引均先查信息模式，重复执行不会报错。
 */

const COLUMN = 'isCompoundCode'
const INDEX = 'idx_orders_user_product_created'

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('orders', COLUMN))) {
    await knex.raw(`ALTER TABLE \`orders\` ADD COLUMN \`${COLUMN}\` TINYINT(1) NOT NULL DEFAULT 0`)
    console.log('[migration 0045] orders 新增 isCompoundCode')
  } else {
    console.log('[migration 0045] orders.isCompoundCode 已存在，跳过加列')
  }

  if (!(await hasIndex(knex, 'orders', INDEX))) {
    await knex.raw(
      `CREATE INDEX \`${INDEX}\` ON \`orders\` (\`userId\`, \`productId\`, \`createdAt\`)`
    )
    console.log('[migration 0045] orders 新增 idx_orders_user_product_created')
  } else {
    console.log('[migration 0045] idx_orders_user_product_created 已存在，跳过建索引')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, 'orders', INDEX)) {
    await knex.raw(`DROP INDEX \`${INDEX}\` ON \`orders\``)
    console.log('[migration 0045] 已移除 idx_orders_user_product_created')
  }
  if (await knex.schema.hasColumn('orders', COLUMN)) {
    await knex.raw(`ALTER TABLE \`orders\` DROP COLUMN \`${COLUMN}\``)
    console.log('[migration 0045] 已移除 orders.isCompoundCode')
  }
}
