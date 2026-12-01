/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 订单备注：管理后台「每日收单」确认收单时填写的备注。
 *
 * 归属订单本身（orders.remark），不随「已收单」标记的取消而删除，
 * 用于给复合码订单补充子任务名称等专属产品描述，并在各端做单记录中展示。
 *
 * 只加列，不改历史数据；存量订单默认空串保持原有展示。
 * 幂等：加列前检查 information_schema，重复执行不报错。
 */

const TABLE = 'orders'
const COLUMN = 'remark'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`${COLUMN}\` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '管理端收单备注：用于区分复合码内的子任务名称'`
    )
    console.log('[migration 0047] orders 新增 remark')
  } else {
    console.log('[migration 0047] orders.remark 已存在，跳过加列')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(TABLE, COLUMN)) {
    await knex.raw(`ALTER TABLE \`${TABLE}\` DROP COLUMN \`${COLUMN}\``)
    console.log('[migration 0047] 已移除 orders.remark')
  }
}
