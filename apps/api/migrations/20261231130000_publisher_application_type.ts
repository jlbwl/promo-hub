/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 入驻申请区分账号子类型（放单者开通复用同一套材料与审核记录）。
 *
 * 口径（见 docs/用户端我要放单_实现方案与分析.md §8 P1「开通」）：
 * - 放单者不走第四种角色，而是「经理账号子类型」：申请记录标记 accountType='publisher'，
 *   审核通过后建 managers 行（accountType=publisher、teamName 置空）并写 publisher_profiles；
 * - 存量申请默认 'manager'，行为完全不变，无需业务回填。
 *
 * 幂等：先查 information_schema，重复执行不报错。
 */

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasColumn(knex, 'manager_applications', 'accountType')) {
    console.log('[migration 20261231130000] manager_applications.accountType 已存在，跳过')
    return
  }

  await knex.raw(
    "ALTER TABLE `manager_applications` ADD COLUMN `accountType` VARCHAR(20) NOT NULL DEFAULT 'manager' " +
      "COMMENT '申请类型：manager=渠道经理入驻 / publisher=放单者开通' AFTER `phone`"
  )
  console.log("[migration 20261231130000] manager_applications.accountType 已新增（存量默认 'manager'）")
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：migrate:down 已禁用，这里仅保留结构回滚能力供演练脚本使用。
  if (await hasColumn(knex, 'manager_applications', 'accountType')) {
    await knex.raw('ALTER TABLE `manager_applications` DROP COLUMN `accountType`')
    console.log('[migration 20261231130000] 已移除 manager_applications.accountType')
  }
}
