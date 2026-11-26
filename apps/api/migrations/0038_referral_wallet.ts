/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：独立钱包与流水。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准。
 * 钱包只承载拉新收益，与既有订单佣金结算表完全隔离，双账本在 UI 分开展示；
 * 可用余额允许为负（撤销/回补后形成欠款，提现锁定），因此不做非负约束；
 * wallet_record 只追加，idempotencyKey 唯一，保证任一业务事件最多记一次账。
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
  if (!(await hasTable(knex, 'user_wallet'))) {
    await createUtf8Table(knex, 'user_wallet', (table) => {
      table.string('userId', 100).primary()
      table.bigint('availableCents').notNullable().defaultTo(0)
      table.bigint('pendingCents').notNullable().defaultTo(0)
      table.bigint('frozenCents').notNullable().defaultTo(0)
      table.bigint('withdrawnCents').notNullable().defaultTo(0)
      table.bigint('version').notNullable().defaultTo(0)
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    })
    console.log('[migration 0038] 新建 user_wallet')
  } else {
    console.log('[migration 0038] user_wallet 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'wallet_record'))) {
    await createUtf8Table(knex, 'wallet_record', (table) => {
      table.string('id', 100).primary()
      table.string('userId', 100).notNullable()
      table.string('type', 32).notNullable()
      table.specificType('direction', 'TINYINT').notNullable().defaultTo(1)
      table.bigint('amountCents').notNullable()
      table.string('status', 16).notNullable().defaultTo('pending')
      table.date('settleDate').nullable()
      table.string('orderId', 100).notNullable().defaultTo('')
      table.string('inviteeId', 100).notNullable().defaultTo('')
      table.string('inviteRelationId', 100).notNullable().defaultTo('')
      table.integer('rateBps').notNullable().defaultTo(0)
      table.json('calcSnapshot').nullable()
      table.boolean('isShadow').notNullable().defaultTo(false)
      table.string('idempotencyKey', 120).notNullable()
      table.string('remark', 500).notNullable().defaultTo('')
      table.string('createdBy', 100).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.unique(['idempotencyKey'], { indexName: 'uniq_wallet_record_idem' })
      table.index(['userId', 'createdAt'], 'idx_wallet_record_user_time')
      table.index(['status', 'settleDate'], 'idx_wallet_record_status_settle')
      table.index(['orderId'], 'idx_wallet_record_order')
    })
    console.log('[migration 0038] 新建 wallet_record')
  } else {
    console.log('[migration 0038] wallet_record 已存在，跳过建表')
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('wallet_record')
  await knex.schema.dropTableIfExists('user_wallet')
  console.log('[migration 0038] 已回滚 wallet_record / user_wallet')
}