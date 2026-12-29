/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 渠道经理入驻申请工单。
 *
 * 业务背景：管理后台对外开放渠道经理入驻后，申请人通过公开表单提交
 * 「营业执照 + 法人身份证头像页 + 法人实名手机号」，管理员审核通过后
 * 才创建 managers 账号；该手机号之后走既有短信验证码登录。
 *
 * 设计要点：
 * - 只新增表，不改 managers 结构：审核通过时复用 insertManager 写入启用态账号；
 * - 证照只存「私有目录内的文件名 + 元信息」，不落 /uploads，下载必须管理员鉴权；
 * - pendingPhone 生成列 + 唯一索引保证「同一手机号只能有一条待审核申请」，
 *   并发/重复提交由数据库兜底（非 pending 行该列为 NULL，不占唯一位置）；
 * - 手机号原值入库（审核通过要写进 managers.phone），列表接口出参统一脱敏。
 *
 * 幂等：建表前检查 hasTable，重复执行不报错。
 */

const TABLE = 'manager_applications'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    console.log('[migration 20261229150000] manager_applications 已存在，跳过建表')
    return
  }

  await knex.schema.createTable(TABLE, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)
    table.string('id', 64).primary()
    // 法人实名手机号：审核通过后写入 managers.phone，用于接收登录验证码
    table.string('phone', 50).notNullable()
    // 营业执照
    table.string('licenseStorageKey', 255).notNullable()
    table.string('licenseFileName', 255).notNullable().defaultTo('')
    table.string('licenseMime', 100).notNullable().defaultTo('')
    table.integer('licenseSize').notNullable().defaultTo(0)
    // 法人身份证头像页
    table.string('idCardStorageKey', 255).notNullable()
    table.string('idCardFileName', 255).notNullable().defaultTo('')
    table.string('idCardMime', 100).notNullable().defaultTo('')
    table.integer('idCardSize').notNullable().defaultTo(0)
    // 申请人期望的渠道名称（选填）：审核通过时作为新建渠道的团队名称
    table.string('teamName', 200).notNullable().defaultTo('')
    // pending / approved / rejected
    table.string('status', 16).notNullable().defaultTo('pending')
    // 驳回原因：驳回时必填，列表回显给管理员
    table.string('rejectReason', 500).notNullable().defaultTo('')
    table.string('handledBy', 100).notNullable().defaultTo('')
    table.datetime('handledAt').nullable()
    // 审核通过后创建的渠道账号
    table.string('managerId', 100).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

    table.index(['status', 'createdAt'], 'idx_ma_status_created')
    table.index(['phone', 'status'], 'idx_ma_phone_status')
    table.index(['managerId'], 'idx_ma_manager')
  })

  // 同一手机号仅允许一条 pending：并发重复提交时由唯一索引拒绝
  await knex.raw(
    `ALTER TABLE \`${TABLE}\` ADD COLUMN \`pendingPhone\` VARCHAR(50) ` +
      "GENERATED ALWAYS AS (IF(`status` = 'pending', `phone`, NULL)) STORED COMMENT '待审核手机号生成列：仅 pending 占唯一位置'"
  )
  await knex.raw(
    `CREATE UNIQUE INDEX \`uniq_ma_pending_phone\` ON \`${TABLE}\` (\`pendingPhone\`)`
  )

  console.log('[migration 20261229150000] 新建 manager_applications')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
  console.log('[migration 20261229150000] 已回滚 manager_applications')
}
