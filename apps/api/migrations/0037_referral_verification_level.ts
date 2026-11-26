/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：实名审核与用户等级。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准。
 * 实名信息只落 AES-256-GCM 密文、HMAC 摘要与脱敏展示值，禁止明文入库；
 * idCardHash 唯一，保证同一证件不能绑定多个账户。
 * user_level 以 userId 为主键，初始青铜，由定时任务按直属/团队数据重算。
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

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, 'user_verification'))) {
    await createUtf8Table(knex, 'user_verification', (table) => {
      table.string('id', 100).primary()
      table.string('userId', 100).notNullable()
      table.string('realNameMasked', 64).notNullable().defaultTo('')
      table.text('realNameEnc').nullable()
      table.string('idCardMasked', 32).notNullable().defaultTo('')
      table.text('idCardEnc').nullable()
      table.string('idCardHash', 64).notNullable()
      table.string('bankCardFingerprint', 64).notNullable().defaultTo('')
      table.string('bankName', 100).notNullable().defaultTo('')
      table.string('status', 16).notNullable().defaultTo('pending')
      table.string('submitIp', 64).notNullable().defaultTo('')
      table.datetime('submittedAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('reviewedAt').nullable()
      table.string('reviewedBy', 100).notNullable().defaultTo('')
      table.string('rejectReason', 500).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.unique(['userId'], { indexName: 'uniq_user_verification_user' })
      table.unique(['idCardHash'], { indexName: 'uniq_user_verification_idcard' })
      table.index(['status', 'submittedAt'], 'idx_user_verification_status')
    })
    console.log('[migration 0037] 新建 user_verification')
  } else {
    console.log('[migration 0037] user_verification 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'user_level'))) {
    await createUtf8Table(knex, 'user_level', (table) => {
      table.string('userId', 100).primary()
      table.string('currentLevelCode', 32).notNullable().defaultTo('bronze')
      table.string('maxLevelCode', 32).notNullable().defaultTo('bronze')
      table.integer('commissionRateBps').notNullable().defaultTo(300)
      table.integer('prepayBonusPoints').notNullable().defaultTo(0)
      table.integer('inviteCount').notNullable().defaultTo(0)
      table.integer('teamOrderCount').notNullable().defaultTo(0)
      table.integer('passRateBps30d').nullable()
      table.integer('orderCount30d').notNullable().defaultTo(0)
      table.boolean('prepayFrozen').notNullable().defaultTo(false)
      table.string('frozenReason', 500).notNullable().defaultTo('')
      table.datetime('levelChangedAt').nullable()
      table.datetime('statsUpdatedAt').nullable()
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.index(['currentLevelCode'], 'idx_user_level_current')
      table.index(['prepayFrozen'], 'idx_user_level_frozen')
    })
    console.log('[migration 0037] 新建 user_level')
  } else {
    console.log('[migration 0037] user_level 已存在，跳过建表')
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('user_level')
  await knex.schema.dropTableIfExists('user_verification')
  console.log('[migration 0037] 已回滚 user_level / user_verification')
}