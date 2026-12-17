/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 客服「验证身份后查本人佣金/结算」审计表。
 *
 * 每次内部查询落一行：谁（keyId + 来源渠道）、查了谁（targetUserId）、
 * 什么时间、结果（ok / not_found）、返回几条明细与已发放金额、调用来源 IP。
 *
 * 约束：
 * - 不存手机号、不存姓名、不存 channelUserId 之外的身份信息；
 * - 只增不改；查无此号也要写 not_found，便于发现遍历 userId 的行为；
 * - 与应用层限流配合：审计是事后追溯，限流是事前拦截。
 *
 * 幂等：先查 hasTable / information_schema.statistics，重复执行不会报错。
 */

const AUDIT_TABLE = 'ai_commission_audits'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(AUDIT_TABLE))) {
    await knex.schema.createTable(AUDIT_TABLE, (table) => {
      table.charset(TABLE_CHARSET)
      table.collate(TABLE_COLLATION)

      table.specificType('id', 'BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY')
      // 调用方内部密钥（who）
      table.string('keyId', 64).notNullable()
      // 来源渠道：wecom_kf / web
      table.string('channel', 32).notNullable().defaultTo('')
      // 渠道侧用户标识（企微 external_userid / 站内 visitorId），不涉及手机号
      table.string('channelUserId', 128).notNullable().defaultTo('')
      // 被查询的 promo 用户（whom）
      table.string('targetUserId', 100).notNullable()
      // 动作：commission_summary
      table.string('action', 32).notNullable().defaultTo('commission_summary')
      // 结果：ok / not_found
      table.string('result', 16).notNullable()
      table.integer('itemCount').notNullable().defaultTo(0)
      table.decimal('settledAmount', 12, 2).notNullable().defaultTo(0)
      table.string('ip', 64).notNullable().defaultTo('')
      table.specificType('createdAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')

      table.index(['targetUserId', 'createdAt'], 'idx_comm_audit_target')
      table.index(['keyId', 'createdAt'], 'idx_comm_audit_key')
    })
    console.log(`[migration 20261217120000] 新建 ${AUDIT_TABLE}`)
  } else {
    console.log(`[migration 20261217120000] ${AUDIT_TABLE} 已存在，跳过建表`)
  }

  if (!(await hasIndex(knex, AUDIT_TABLE, 'idx_comm_audit_target'))) {
    await knex.raw(
      `CREATE INDEX \`idx_comm_audit_target\` ON \`${AUDIT_TABLE}\` (\`targetUserId\`, \`createdAt\`)`
    )
    console.log('[migration 20261217120000] 新增 idx_comm_audit_target')
  }
  if (!(await hasIndex(knex, AUDIT_TABLE, 'idx_comm_audit_key'))) {
    await knex.raw(
      `CREATE INDEX \`idx_comm_audit_key\` ON \`${AUDIT_TABLE}\` (\`keyId\`, \`createdAt\`)`
    )
    console.log('[migration 20261217120000] 新增 idx_comm_audit_key')
  }
}

export async function down(): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用）
  console.log('[migration 20261217120000] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
