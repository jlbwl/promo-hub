/* eslint-disable no-console -- 迁移脚本需要输出建表结果 */
import type { Knex } from 'knex'

/**
 * 资金状态变更通知（用户端消息中心）。
 *
 * 口径：
 * - 一行 = 一条站内通知，收款人只可能是普通用户（orders.userId）；
 * - type 固定为 prepayment（预付款已打款）/ settlement（结算款/尾款已打款）；
 * - content 在写入时固化金额与产品名，后续产品改名不影响历史通知；
 * - isRead 默认 0（未读），只允许通知归属人本人置 1。
 *
 * 索引：
 * - (userId, createdAt)：列表按人 + 时间倒序，避免全表扫描；
 * - (userId, isRead)：未读角标计数只扫本人未读行。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */

const TABLE = 'notifications'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    console.log(`[migration 20261220120000] ${TABLE} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(TABLE, (table) => {
    table.charset('utf8mb4')
    table.collate('utf8mb4_unicode_ci')
    table.string('id', 100).primary()
    table.string('userId', 100).notNullable().defaultTo('')
    // prepayment / settlement
    table.string('type', 32).notNullable().defaultTo('')
    table.string('title', 200).notNullable().defaultTo('')
    table.string('content', 1000).notNullable().defaultTo('')
    table.boolean('isRead').notNullable().defaultTo(false)
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    // 列表查询：WHERE userId = ? ORDER BY createdAt DESC
    table.index(['userId', 'createdAt'], 'idx_notifications_user_created')
    // 未读计数：WHERE userId = ? AND isRead = 0
    table.index(['userId', 'isRead'], 'idx_notifications_user_unread')
  })

  console.log(`[migration 20261220120000] ${TABLE} 已就绪（userId + createdAt / isRead 双索引）`)
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），通知表保留历史可读性
  console.log('[migration 20261220120000] down 不执行任何操作（禁止 migrate:down）')
}
