/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：等级配置与全局参数。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准；
 * 两张配置表随迁移写入初始值，业务侧只读，后续调参走后台配置页。
 * 幂等：建表前检查 hasTable，种子行使用 INSERT IGNORE，重跑不覆盖已调整的配置。
 */

const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

function createUtf8Table(
  knex: Knex,
  tableName: string,
  callback: (table: Knex.CreateTableBuilder) => void
): Knex.SchemaBuilder {
  return knex.schema.createTable(tableName, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)
    callback(table)
  })
}

const LEVEL_ROWS = [
  {
    id: 'level_bronze',
    levelCode: 'bronze',
    levelName: '青铜',
    minInviteCount: 0,
    minOrderCount: 0,
    commissionRateBps: 300,
    prepayBonusPoints: 0,
    depositCents: 0,
    productScope: null,
    enabled: true,
    sortOrder: 10,
  },
  {
    id: 'level_silver',
    levelCode: 'silver',
    levelName: '白银',
    minInviteCount: 3,
    minOrderCount: 10,
    commissionRateBps: 600,
    prepayBonusPoints: 5,
    depositCents: 0,
    productScope: null,
    enabled: true,
    sortOrder: 20,
  },
  {
    id: 'level_gold',
    levelCode: 'gold',
    levelName: '黄金',
    minInviteCount: 10,
    minOrderCount: 50,
    commissionRateBps: 800,
    prepayBonusPoints: 10,
    depositCents: 0,
    productScope: null,
    enabled: true,
    sortOrder: 30,
  },
  {
    id: 'level_diamond',
    levelCode: 'diamond',
    levelName: '钻石',
    minInviteCount: 30,
    minOrderCount: 200,
    commissionRateBps: 1000,
    prepayBonusPoints: 15,
    depositCents: 0,
    productScope: null,
    enabled: true,
    sortOrder: 40,
  },
  {
    id: 'level_black',
    levelCode: 'black',
    levelName: '黑卡',
    minInviteCount: 80,
    minOrderCount: 600,
    commissionRateBps: 1000,
    prepayBonusPoints: 20,
    depositCents: 200000,
    productScope: null,
    enabled: false,
    sortOrder: 50,
  },
]

const SETTINGS_ROW = {
  id: 1,
  node1RewardCents: 3000,
  node2RewardCents: 10000,
  node2OrderTarget: 3,
  node2WindowDays: 90,
  observationDays: 7,
  attributionWindowDays: 30,
  passRateRedlineBps: 1000,
  fraudMinOrderCount: 20,
  prepayCapPercent: 85,
  withdrawMinCents: 10000,
  withdrawBatchDays: '10,25',
  freezeEnabled: true,
  updatedBy: 'migration_0035',
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, 'invite_level'))) {
    await createUtf8Table(knex, 'invite_level', (table) => {
      table.string('id', 100).primary()
      table.string('levelCode', 32).notNullable().unique()
      table.string('levelName', 64).notNullable()
      table.integer('minInviteCount').notNullable().defaultTo(0)
      table.integer('minOrderCount').notNullable().defaultTo(0)
      table.integer('commissionRateBps').notNullable().defaultTo(300)
      table.integer('prepayBonusPoints').notNullable().defaultTo(0)
      table.json('productScope').nullable()
      table.bigint('depositCents').notNullable().defaultTo(0)
      table.boolean('enabled').notNullable().defaultTo(true)
      table.integer('sortOrder').notNullable().defaultTo(0)
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.index(['sortOrder'], 'idx_invite_level_sort')
    })
    console.log('[migration 0035] 新建 invite_level')
  } else {
    console.log('[migration 0035] invite_level 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'referral_settings'))) {
    await createUtf8Table(knex, 'referral_settings', (table) => {
      table.tinyint('id').notNullable().primary()
      table.bigint('node1RewardCents').notNullable().defaultTo(3000)
      table.bigint('node2RewardCents').notNullable().defaultTo(10000)
      table.integer('node2OrderTarget').notNullable().defaultTo(3)
      table.integer('node2WindowDays').notNullable().defaultTo(90)
      table.integer('observationDays').notNullable().defaultTo(7)
      table.integer('attributionWindowDays').notNullable().defaultTo(30)
      table.integer('passRateRedlineBps').notNullable().defaultTo(1000)
      table.integer('fraudMinOrderCount').notNullable().defaultTo(20)
      table.integer('prepayCapPercent').notNullable().defaultTo(85)
      table.bigint('withdrawMinCents').notNullable().defaultTo(10000)
      table.string('withdrawBatchDays', 32).notNullable().defaultTo('10,25')
      table.boolean('freezeEnabled').notNullable().defaultTo(true)
      table.string('updatedBy', 100).notNullable().defaultTo('')
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    })
    console.log('[migration 0035] 新建 referral_settings')
  } else {
    console.log('[migration 0035] referral_settings 已存在，跳过建表')
  }

  await knex('invite_level').insert(LEVEL_ROWS).onConflict('levelCode').ignore()
  await knex('referral_settings').insert(SETTINGS_ROW).onConflict('id').ignore()
  console.log('[migration 0035] 等级与全局参数种子已就绪（INSERT IGNORE）')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('referral_settings')
  await knex.schema.dropTableIfExists('invite_level')
  console.log('[migration 0035] 已回滚 invite_level / referral_settings')
}