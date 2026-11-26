/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 拉新激励：邀请码、行为流水与绑定关系。
 *
 * 字段命名以《拉新激励体系适配实施规划》3.2 节 DDL 为准。
 * invite_code 独立于 users.id 发码，避免可枚举的用户 ID 被直接当邀请码使用；
 * invite_event 只追加不改写，承载 30 天归因窗口与 IP 聚集风控；
 * invite_relation 以 inviteeId 唯一约束保证「一个账号一生只能被邀请一次」，
 * 不建外键（订单可被物理删除，用户禁用但保留，历史资金链不做级联）。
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
  if (!(await hasTable(knex, 'invite_code'))) {
    await createUtf8Table(knex, 'invite_code', (table) => {
      table.string('id', 100).primary()
      table.string('userId', 100).notNullable()
      table.string('code', 16).notNullable()
      table.string('status', 20).notNullable().defaultTo('active')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('rotatedAt').nullable()
      table.unique(['userId'], { indexName: 'uniq_invite_code_user' })
      table.unique(['code'], { indexName: 'uniq_invite_code_code' })
      table.index(['status'], 'idx_invite_code_status')
    })
    console.log('[migration 0036] 新建 invite_code')
  } else {
    console.log('[migration 0036] invite_code 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'invite_event'))) {
    await createUtf8Table(knex, 'invite_event', (table) => {
      table.string('id', 100).primary()
      table.string('eventType', 16).notNullable()
      table.string('code', 16).notNullable().defaultTo('')
      table.string('inviterId', 100).notNullable()
      table.string('userId', 100).notNullable().defaultTo('')
      table.string('channel', 32).notNullable().defaultTo('')
      table.string('ip', 64).notNullable().defaultTo('')
      table.string('userAgent', 500).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.index(['code', 'createdAt'], 'idx_invite_event_code_time')
      table.index(['ip', 'createdAt'], 'idx_invite_event_ip_time')
      table.index(['userId'], 'idx_invite_event_user')
    })
    console.log('[migration 0036] 新建 invite_event')
  } else {
    console.log('[migration 0036] invite_event 已存在，跳过建表')
  }

  if (!(await hasTable(knex, 'invite_relation'))) {
    await createUtf8Table(knex, 'invite_relation', (table) => {
      table.string('id', 100).primary()
      table.string('inviterId', 100).notNullable()
      table.string('inviteeId', 100).notNullable()
      table.string('inviteCode', 16).notNullable().defaultTo('')
      table.string('channel', 32).notNullable().defaultTo('')
      table.string('clickEventId', 100).notNullable().defaultTo('')
      table.datetime('boundAt').notNullable().defaultTo(knex.fn.now())
      table.string('bindIp', 64).notNullable().defaultTo('')
      table.string('bindUserAgent', 500).notNullable().defaultTo('')
      table.string('node1Status', 16).notNullable().defaultTo('pending')
      table.bigint('node1RewardCents').notNullable().defaultTo(0)
      table.datetime('node1GrantedAt').nullable()
      table.string('node2Status', 16).notNullable().defaultTo('waiting')
      table.bigint('node2RewardCents').notNullable().defaultTo(0)
      table.string('node2TriggerOrderId', 100).notNullable().defaultTo('')
      table.datetime('node2GrantedAt').nullable()
      table.string('observeStatus', 16).notNullable().defaultTo('pending')
      table.datetime('observeCheckedAt').nullable()
      table.string('status', 16).notNullable().defaultTo('pending_verify')
      table.string('abnormalReason', 500).notNullable().defaultTo('')
      table.string('identityFingerprint', 64).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
      table.unique(['inviteeId'], { indexName: 'uniq_invite_relation_invitee' })
      table.index(['inviterId', 'status'], 'idx_invite_relation_inviter')
      table.index(['observeStatus', 'boundAt'], 'idx_invite_relation_observe')
      table.index(['node2Status', 'boundAt'], 'idx_invite_relation_node2')
    })
    console.log('[migration 0036] 新建 invite_relation')
  } else {
    console.log('[migration 0036] invite_relation 已存在，跳过建表')
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('invite_relation')
  await knex.schema.dropTableIfExists('invite_event')
  await knex.schema.dropTableIfExists('invite_code')
  console.log('[migration 0036] 已回滚 invite_relation / invite_event / invite_code')
}