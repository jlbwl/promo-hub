/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 用户端「已交单」标记：工作室在用户端确认有效单并提交平台收单。
 *
 * 与「已收单」（daily_order_receipts 独立表）不同，交单标记直接挂在订单上：
 * 用户端待交单/待收单列表需要高频按 submitted 过滤，列存储可索引、免 JOIN。
 * 该标记与审核状态机正交，不参与金额/单数/佣金任何统计口径。
 *
 * 只加列，不改历史数据：存量订单 submitted=0（未交单），
 * 由 3 天保质期的惰性清理与存量一次性清理处理历史残留。
 * 幂等：加列前检查 information_schema，重复执行不报错。
 */

const TABLE = 'orders'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(TABLE, 'submitted'))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`submitted\` TINYINT(1) NOT NULL DEFAULT 0 COMMENT '用户端已交单标记（正交于审核状态机）'`
    )
    console.log('[migration 20261205210000] orders 新增 submitted')
  } else {
    console.log('[migration 20261205210000] orders.submitted 已存在，跳过加列')
  }

  if (!(await knex.schema.hasColumn(TABLE, 'submittedAt'))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD COLUMN \`submittedAt\` DATETIME NULL COMMENT '交单时间（未交单为 NULL）'`
    )
    console.log('[migration 20261205210000] orders 新增 submittedAt')
  } else {
    console.log('[migration 20261205210000] orders.submittedAt 已存在，跳过加列')
  }
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：资金相关迁移不提供回滚，从 pre-migrate 快照恢复
  console.log('[migration 20261205210000] down 不执行任何操作（资金类迁移不可回滚）')
}
