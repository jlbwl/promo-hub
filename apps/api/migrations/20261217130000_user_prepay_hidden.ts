/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 主账户「隐藏预付」偏好落库（可空，历史行不回填）。
 *
 * 背景：产品大厅新增「显示预付 / 隐藏预付」开关，与「隐藏价格」同口径——
 * 偏好按账号持久化，换设备登录状态一致，不写设备级 localStorage。
 * 口径：列可空，NULL 表示从未设置，读取时一律按「显示预付」（false）处理，
 * 因此历史行无需回填，也不存在默认隐藏导致大厅看不到预付比例。
 * 与 priceHidden 各自独立：任一开关的写入都不会影响另一个。
 * 幂等：先查 information_schema，重复执行不报错。
 */

const TABLE = 'users'
const COLUMN = 'prepayHidden'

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
    throw new Error(`[migration 20261217130000] 非法标识符：${TABLE}.${COLUMN}`)
  }
  if (await hasColumn(knex, TABLE, COLUMN)) {
    console.log(`[migration 20261217130000] ${TABLE}.${COLUMN} 已存在，跳过`)
    return
  }
  // INSTANT 加列：不重建表、不锁写入；列追加到表尾，兼容所有 8.0.x
  await knex.raw(
    `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` BOOLEAN NULL, ALGORITHM=INSTANT`
  )
  console.log(`[migration 20261217130000] 新增 ${TABLE}.${COLUMN}（可空，NULL 按显示预付处理）`)
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261217130000] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
