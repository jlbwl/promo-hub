import type { Knex } from 'knex'

/**
 * 团队名称唯一性注册表。
 *
 * 团队名称（users.teamName）与渠道名称（managers.teamName）共用同一命名空间，
 * 跨表唯一无法用单表唯一索引表达，因此用 nameKey 主键做并发兜底：
 * - nameKey = lower(去首尾空白 + 连续空白折叠后的团队名)，与 TeamNameService 口径一致；
 * - 写入与实体创建/改名放在同一事务，主键冲突即视为并发撞名；
 * - 该表只兜唯一性，不改变「名称一致即同一团队」的对外口径。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 * 不修改 users / managers / customers 任何既有结构，存量数据不动。
 */
const TABLE = 'team_name_registry'
const OWNER_INDEX = 'idx_team_name_registry_owner'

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
    table.string('nameKey', 200).primary()
    table.string('name', 200).notNullable()
    // user | manager
    table.string('ownerType', 20).notNullable()
    table.string('ownerId', 100).notNullable()
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

    table.index(['ownerId'], OWNER_INDEX)
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
}
