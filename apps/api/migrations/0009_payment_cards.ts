import type { Knex } from 'knex'

/**
 * 团队收款信息卡（阶段 2）。
 *
 * 一团队一张卡：
 * - customers.teamUserId 唯一，锚定 users.id；groupName 仍是对外关联的团队名称；
 * - 三字段为支付宝号码、支付宝收款码、微信收款码，卡片只存文件 ID，不存公开 URL；
 * - payment_qrcode_files 记录文件归属，阶段 3 只需切换到私有目录与签名 URL，表结构不用再动。
 *
 * 幂等：建列/建表前检查 information_schema，重复执行不报错。
 * 不修改既有列、不动存量数据。
 */
const CUSTOMERS = 'customers'
const FILES = 'payment_qrcode_files'
const TEAM_USER_INDEX = 'uk_customers_teamUserId'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, index: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: index })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, CUSTOMERS)) {
    // 逐列判断，避免重复执行时 ALTER 报错
    const columns: Array<[string, (table: Knex.AlterTableBuilder) => void]> = [
      ['alipayAccount', (table) => table.string('alipayAccount', 200).notNullable().defaultTo('')],
      ['alipayQrFileId', (table) => table.string('alipayQrFileId', 100).nullable()],
      ['wechatQrFileId', (table) => table.string('wechatQrFileId', 100).nullable()],
      ['teamUserId', (table) => table.string('teamUserId', 100).nullable()],
    ]
    for (const [column, build] of columns) {
      if (await hasColumn(knex, CUSTOMERS, column)) continue
      await knex.schema.alterTable(CUSTOMERS, (table) => build(table))
    }
    if (!(await hasIndex(knex, CUSTOMERS, TEAM_USER_INDEX))) {
      await knex.schema.alterTable(CUSTOMERS, (table) => {
        table.unique(['teamUserId'], { indexName: TEAM_USER_INDEX })
      })
    }
  }

  if (await hasTable(knex, FILES)) return

  await knex.schema.createTable(FILES, (table) => {
    table.string('id', 100).primary()
    table.string('cardId', 100).notNullable()
    // alipay | wechat
    table.string('type', 20).notNullable()
    // 存储目录下的随机文件名，不含团队名/手机号
    table.string('fileName', 200).notNullable()
    table.string('mime', 100).notNullable()
    table.integer('size').notNullable().defaultTo(0)
    table.string('uploadedBy', 100).notNullable()
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('deletedAt').nullable()

    table.index(['cardId', 'type'], 'idx_payment_files_card')
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(FILES)

  if (!(await hasTable(knex, CUSTOMERS))) return
  if (await hasIndex(knex, CUSTOMERS, TEAM_USER_INDEX)) {
    await knex.schema.alterTable(CUSTOMERS, (table) => {
      table.dropUnique(['teamUserId'], TEAM_USER_INDEX)
    })
  }
  for (const column of ['teamUserId', 'wechatQrFileId', 'alipayQrFileId', 'alipayAccount']) {
    if (!(await hasColumn(knex, CUSTOMERS, column))) continue
    await knex.schema.alterTable(CUSTOMERS, (table) => {
      table.dropColumn(column)
    })
  }
}
