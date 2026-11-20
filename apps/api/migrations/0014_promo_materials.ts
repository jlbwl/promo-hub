import type { Knex } from 'knex'

/**
 * 宣传资料：攻略内容（promo_materials）+ 首页轮播位（promo_banners）。
 *
 * 设计要点：
 * - 内容与展示分离：轮播只是展示位，通过 materialId 指向一条攻略；同一攻略可被多张轮播引用；
 * - 只新增表，不改任何旧表，回滚代码后两张表变为无引用的孤儿表，不影响旧功能；
 * - 一期只写 contentFormat = rich_text，images 为「长图」预留；
 * - publishAt / endAt 一期不做定时任务，仅在查询时做可见性过滤。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */
const MATERIAL_TABLE = 'promo_materials'
const BANNER_TABLE = 'promo_banners'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, MATERIAL_TABLE))) {
    await knex.schema.createTable(MATERIAL_TABLE, (table) => {
      table.string('id', 64).primary()
      // 攻略标题：首页轮播的叠加文案直接取这里，改标题即改轮播文案
      table.string('title', 200).notNullable()
      table.string('summary', 500).notNullable().defaultTo('')
      // 2:1 封面，走 /upload/promo-cover，落 /uploads/promo/
      table.string('coverImage', 1000).notNullable().defaultTo('')
      // 入库前已 sanitizeRichText 的 HTML
      table.text('content', 'longtext').notNullable()
      table.string('contentFormat', 20).notNullable().defaultTo('rich_text')
      table.integer('sort').notNullable().defaultTo(0)
      table.string('status', 20).notNullable().defaultTo('draft')
      table.datetime('publishAt').nullable()
      table.datetime('endAt').nullable()
      table.string('createdBy', 100).notNullable().defaultTo('')
      table.string('updatedBy', 100).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.index(['status', 'sort'], 'idx_pm_status_sort')
      table.index(['publishAt'], 'idx_pm_publishAt')
    })
  }

  if (!(await hasTable(knex, BANNER_TABLE))) {
    await knex.schema.createTable(BANNER_TABLE, (table) => {
      table.string('id', 64).primary()
      // 运营备注 + 图片 alt，不参与展示文案
      table.string('title', 200).notNullable().defaultTo('')
      table.string('imageUrl', 1000).notNullable()
      table.string('linkType', 20).notNullable().defaultTo('none')
      table.string('materialId', 64).nullable()
      table.string('linkUrl', 1000).notNullable().defaultTo('')
      table.integer('sort').notNullable().defaultTo(0)
      table.string('status', 20).notNullable().defaultTo('draft')
      table.datetime('startAt').nullable()
      table.datetime('endAt').nullable()
      table.string('createdBy', 100).notNullable().defaultTo('')
      table.string('updatedBy', 100).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.index(['status', 'sort'], 'idx_pb_status_sort')
      table.index(['materialId'], 'idx_pb_materialId')
    })
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(BANNER_TABLE)
  await knex.schema.dropTableIfExists(MATERIAL_TABLE)
}
