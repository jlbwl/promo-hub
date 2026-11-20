import type { Knex } from 'knex'

/**
 * 「一键派单 → 导出表格」快照表。
 *
 * 用途：记录每一次成功导出时的产品集合（id / 分类 / 名称 / 推广费 / 描述 / 单选框组签名），
 * 下一次导出以最新一份作为「上次导出」基线，计算 上新 / 涨价 / 降价 / 换文件 / 下架。
 *
 * 设计取舍：
 * - 单行存整份 JSON（items），读写均为整份、无按单项查询需求，写入天然原子；
 * - 保留最近 20 份，写入后按 id 截断，避免无限增长；
 * - 仅管理端访问，走 requireAdmin。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */
const TABLE = 'dispatch_export_snapshots'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) return

  await knex.schema.createTable(TABLE, (table) => {
    table.bigIncrements('id')
    table.datetime('exportedAt').notNullable().defaultTo(knex.fn.now())
    table.string('exportedBy', 100).notNullable().defaultTo('')
    table.string('exportedByName', 200).notNullable().defaultTo('')
    table.integer('itemCount').notNullable().defaultTo(0)
    // 整份快照 JSON；用 longtext 而非 json，兼容既有 MariaDB/MySQL 版本
    table.text('items', 'longtext').notNullable()
    table.index(['exportedAt'], 'idx_exportedAt')
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
}
