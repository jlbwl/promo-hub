/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 主账户「隐藏价格」偏好落库（可空，历史行不回填）。
 *
 * 背景：该偏好原先只存在设备级 localStorage，做不到「主账户在 A 设备隐藏后，
 * 其授权的员工子账户在 B 设备登录同样隐藏」；员工继承的是主账户的偏好，
 * 必须按账号持久化。
 * 口径：列可空，NULL 表示从未设置，读取时一律按「显示价格」（false）处理，
 * 因此历史行无需回填，也不存在默认隐藏导致的看不到价格。
 * 幂等：MySQL DDL 隐式提交，中途失败后重跑本迁移可继续补齐。
 */

const TABLE = 'users'
const COLUMN = 'priceHidden'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!/^[A-Za-z_]+$/.test(TABLE) || !/^[A-Za-z_]+$/.test(COLUMN)) {
    throw new Error(`[migration 0034] 非法标识符：${TABLE}.${COLUMN}`)
  }
  if (await hasColumn(knex, TABLE, COLUMN)) {
    console.log(`[migration 0034] ${TABLE}.${COLUMN} 已存在，跳过`)
    return
  }
  await knex.raw(`ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` BOOLEAN NULL`)
  console.log(`[migration 0034] 新增 ${TABLE}.${COLUMN}（可空，NULL 按显示价格处理）`)
}

export async function down(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, TABLE, COLUMN))) {
    console.log(`[migration 0034] ${TABLE}.${COLUMN} 不存在，无需回滚`)
    return
  }
  await knex.raw(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``)
  console.log(`[migration 0034] 回滚删除 ${TABLE}.${COLUMN}`)
}
