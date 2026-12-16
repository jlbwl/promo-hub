/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 获客系统 P1：线索薄表（promo 侧只存归因与合规凭证）。
 *
 * 业务背景：growth 侧承接会话与 AI 应答，promo 侧只需要知道
 * 「哪个手机号、来自哪个渠道/活动、何时同意、是否已注册」。
 * 因此本表刻意不含会话内容，也不含业绩归属（AI 拉来的注册无业绩归属）。
 *
 * 设计要点：
 * - phoneHash 由应用侧 HMAC-SHA256(normalizePhone(phone)) 计算，SQL 无法生成；
 *   空手机号写 NULL 而不是空串，避免空串互相占用唯一位置（沿用 0049 的 NULLIF 思路）。
 * - 唯一键 (phoneHash, channel, campaignId)：同一人允许在不同渠道留痕，
 *   由 firstTouch 标记该手机号最早的一条，渠道 ROI 统计只算 firstTouch=1，避免重复计数。
 * - phoneEnc 是「可解密回访」密文（AES-256-GCM，v1:base64(iv|ct|tag)），
 *   注册成功后立即清空，最长存活到 createdAt + 180 天。
 * - 不建外键：promoUserId 跨域指向 users.id，但线索需独立留存 180 天，
 *   加 FK 会在用户注销时被级联删除，破坏留存与删除的合规口径。
 *
 * 幂等：建表前检查 hasTable，重复执行不报错。
 */

const TABLE = 'lead_source'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    console.log('[migration 20261216120000] lead_source 已存在，跳过建表')
    return
  }

  await knex.schema.createTable(TABLE, (table) => {
    table.charset(TABLE_CHARSET)
    table.collate(TABLE_COLLATION)

    table.string('leadId', 64).primary()
    // HMAC-SHA256(normalizePhone(phone)) 小写 hex；空号为 NULL
    table.string('phoneHash', 64).nullable().defaultTo(null)
    // 哈希口径版本（算法 + 规范化规则 + 密钥 的联合版本），当前 h1
    table.string('phoneHashKeyId', 16).notNullable().defaultTo('')
    // 手机号后 4 位，仅用于客服核对展示，不可反推
    table.string('phoneTail', 4).notNullable().defaultTo('')
    // AES-256-GCM 密文，AAD = leadId|channel|campaignId；注册成功即清空
    table.string('phoneEnc', 255).nullable().defaultTo(null)

    // douyin / xiaohongshu / tieba / wecom_group / referral / other
    table.string('channel', 32).notNullable().defaultTo('other')
    // 活动/内容 ID，渠道 ROI 的最小粒度
    table.string('campaignId', 64).notNullable().defaultTo('')

    // unverified / verified / registered / revoked / anonymized
    table.string('status', 24).notNullable().defaultTo('unverified')
    // 该手机号的最早一条线索标记：ROI 统计只算 firstTouch=1
    table.boolean('firstTouch').notNullable().defaultTo(true)

    // 注册回填的 promo users.id；未注册为 NULL
    table.string('promoUserId', 100).nullable().defaultTo(null)

    // 合规凭证：同意文案版本 + 全文哈希（举证用）
    table.string('consentVersion', 32).notNullable().defaultTo('')
    table.string('consentTextHash', 64).notNullable().defaultTo('')
    // h5_form / wecom_session / manual_import / other（校验码通过不算同意）
    table.string('consentSource', 24).notNullable().defaultTo('')
    table.datetime('consentAt').nullable()
    table.string('consentIp', 64).notNullable().defaultTo('')
    table.string('consentUserAgent', 512).notNullable().defaultTo('')
    // 撤回同意时间：非空即停止一切触达，并同批清理 PII
    table.datetime('consentRevokedAt').nullable()

    table.datetime('registeredAt').nullable()
    table.datetime('lastSeenAt').nullable()
    // 未注册线索的到期删除时间 = createdAt + 180 天
    table.datetime('expireAt').nullable()

    // 毫秒精度用于游标排序；用 specificType 显式固定，避免 precision 选项被驱动忽略
    table.specificType('createdAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')
    table.specificType('updatedAt', 'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)')

    table.unique(['phoneHash', 'channel', 'campaignId'], 'uniq_lead_source_phone_channel_campaign')
    table.index(['status', 'createdAt'], 'idx_lead_source_status_created')
    table.index(['expireAt'], 'idx_lead_source_expire')
    table.index(['promoUserId'], 'idx_lead_source_promo_user')
    table.index(['channel', 'campaignId'], 'idx_lead_source_channel_campaign')
    table.index(['phoneHash', 'firstTouch'], 'idx_lead_source_phone_first')
  })

  // knex 的 createTable 不支持 ON UPDATE 子句，单独补一条
  await knex.raw(
    'ALTER TABLE `lead_source` MODIFY COLUMN `updatedAt` ' +
      'DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)'
  )

  console.log('[migration 20261216120000] 新建 lead_source')
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216120000] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
