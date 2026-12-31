/* eslint-disable no-console -- 迁移脚本需要输出逐项校验结果 */
import type { Knex } from 'knex'

/**
 * 后台开通放单资格的「核验备注」。
 *
 * 口径（docs/用户端我要放单_实现方案与分析.md §4.2 / §8 运营开通）：
 * - 后台一键开通不经过入驻表单，线下核验过程必须留一句话说明，随审核记录一起落库；
 * - 只新增可空列：入驻申请（apply）与历史记录该列为 NULL，不影响既有读取与审核流；
 * - 备注只在后台开通时必填，由接口层校验，库层不设默认值以免伪造核验信息。
 *
 * 幂等：先查 information_schema，重复执行不报错。
 */

const TABLE = 'manager_applications'
const COLUMN = 'reviewRemark'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasColumn(knex, TABLE, COLUMN)) {
    console.log(`[migration 20261231160000] ${TABLE}.${COLUMN} 已存在，跳过`)
    return
  }

  await knex.raw(
    "ALTER TABLE `manager_applications` ADD COLUMN `reviewRemark` VARCHAR(500) NULL " +
      "COMMENT '后台开通/审核时填写的核验备注（后台一键开通必填，入驻申请为 NULL）'"
  )
  console.log(`[migration 20261231160000] ${TABLE}.${COLUMN} 已新增（可空，存量记录保持 NULL）`)
}

export async function down(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, TABLE, COLUMN))) {
    console.log(`[migration 20261231160000] ${TABLE}.${COLUMN} 不存在，跳过回滚`)
    return
  }
  await knex.raw(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``)
  console.log(`[migration 20261231160000] 已移除 ${TABLE}.${COLUMN}`)
}
