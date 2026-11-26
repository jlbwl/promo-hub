/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：提现申请与打款批次。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准。
 * 申请走「可用余额 → 冻结 → 打款完成转已提现」三段流水；
 * 收款信息存脱敏快照，避免后续用户改名换卡影响已提交的申请；
 * batchId 默认空串便于未入批次的申请落库（不建外键）。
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
  if (!(await hasTable(knex, 'withdraw_apply'))) {
    await createUtf8Table(knex, 'withdraw_apply', (table) => {
      table.string('id', 100).primary()
      table.string('userId', 100).notNullable()
      table.bigint('amountCents').notNullable()
      table.string('status', 16).notNullable().defaultTo('applied')
      table.string('customerId', 100).notNullable().defaultTo('')
      table.string('bankNameSnapshot', 100).notNullable().defaultTo('')
      table.string('accountNameSnapshot', 200).notNullable().defaultTo('')
      table.string('cardNoMasked', 64).notNullable().defaultTo('')
      table.string('batchId', 100).notNullable().defaultTo('')
      table.string('idempotencyKey', 120).notNullable()
      table.datetime('appliedAt').notNullable().defaultTo(knex.fn.now())
      table.string('reviewedBy', 100).notNullable().defaultTo('')
      table.datetime('reviewedAt').nullable()
      table.datetime('paidAt').nullable()
      table.string('voucherUrl', 1000).notNullable().defaultTo('')
      table.string('failReason', 500).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.unique(['idempotencyKey'], { indexName: 'uniq_withdraw_apply_idem' })
      table.index(['userId', 'appliedAt'], 'idx_withdraw_apply_user_time')
      table.index(['status', 'appliedAt'], 'idx_withdraw_apply_status')
      table.index(['batchId'], 'idx_withdraw_apply_batch')
    })
    console.log('[migration 0039] 新建 withdraw_apply')
  } else {
    console.log('[migration 0039] withdraw_apply 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'withdraw_batch'))) {
    await createUtf8Table(knex, 'withdraw_batch', (table) => {
      table.string('id', 100).primary()
      table.string('batchNo', 64).notNullable()
      table.date('settleDate').notNullable()
      table.bigint('totalCents').notNullable().defaultTo(0)
      table.integer('userCount').notNullable().defaultTo(0)
      table.string('status', 16).notNullable().defaultTo('created')
      table.string('createdBy', 100).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('exportedAt').nullable()
      table.datetime('completedAt').nullable()
      table.unique(['batchNo'], { indexName: 'uniq_withdraw_batch_no' })
      table.index(['settleDate'], 'idx_withdraw_batch_settle')
    })
    console.log('[migration 0039] 新建 withdraw_batch')
  } else {
    console.log('[migration 0039] withdraw_batch 已存在，跳过建表')
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('withdraw_batch')
  await knex.schema.dropTableIfExists('withdraw_apply')
  console.log('[migration 0039] 已回滚 withdraw_batch / withdraw_apply')
}