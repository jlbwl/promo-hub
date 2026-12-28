/* eslint-disable no-console -- 迁移脚本需要输出建表结果 */
import type { Knex } from 'knex'

/**
 * 渠道经理站内消息（经理端消息中心）。
 *
 * 与用户端 notifications 的分工：
 * - notifications 只服务下单用户（收款/结算资金通知，带批次与对账语义）；
 * - manager_notifications 只服务渠道经理（产品运营类通知，如「产品被同链接高价产品替代下架」），
 *   没有批次/金额/对账概念，因此单独建表，避免把两类账号的消息混在一张表里。
 *
 * 表结构、索引与命名沿用 notifications 的既有约定：
 * - 一行 = 一条站内消息，只归属一个渠道经理（managerId = managers.id）；
 * - isRead 默认 0，只允许归属人本人置 1；
 * - 内容在写入时固化产品名/价格/链接，后续产品改名不影响历史消息。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */

const TABLE = 'manager_notifications'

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
    console.log(`[migration 20261228120000] ${TABLE} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(TABLE, (table) => {
    table.charset('utf8mb4')
    table.collate('utf8mb4_unicode_ci')
    table.string('id', 100).primary()
    table.string('managerId', 100).notNullable().defaultTo('')
    // product_offline（产品被替代下架） / system（系统提示）
    table.string('type', 32).notNullable().defaultTo('')
    table.string('title', 200).notNullable().defaultTo('')
    table.string('content', 1000).notNullable().defaultTo('')
    table.boolean('isRead').notNullable().defaultTo(false)
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    // 列表查询：WHERE managerId = ? ORDER BY createdAt DESC
    table.index(['managerId', 'createdAt'], 'idx_manager_notifications_owner_created')
    // 未读计数：WHERE managerId = ? AND isRead = 0
    table.index(['managerId', 'isRead'], 'idx_manager_notifications_owner_unread')
  })

  console.log(`[migration 20261228120000] ${TABLE} 已就绪（managerId + createdAt / isRead 双索引）`)
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），消息表保留历史可读性
  console.log('[migration 20261228120000] down 不执行任何操作（禁止 migrate:down）')
}
