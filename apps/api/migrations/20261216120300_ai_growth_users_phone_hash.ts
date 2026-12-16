/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * AI 获客系统 P1：users 增加手机号哈希与获客渠道字段（唯一触碰存量表的迁移）。
 *
 * 业务背景：growth 侧只能提供手机号哈希，promo 侧需要在不暴露明文的前提下
 * 判断「这个人是否已注册」，并把渠道归因落到用户身上供 ROI 统计。
 *
 * 设计要点：
 * - phoneHash 由应用写入 HMAC-SHA256(normalizePhone(phone))，SQL 无法计算，
 *   因此不使用生成列（与 0049 的 phoneUnique 场景不同）；空号写 NULL。
 * - 唯一索引 uniq_users_phone_hash 的两个作用：
 *   ① 给 identities.lookup?phoneHash= 提供索引；
 *   ② 作为「规范化碰撞」的最终防线 —— 两个不同原始值规范化后相同会在回填时
 *      直接报 1062，从而强制在回填阶段暴露，而不是悄悄产生歧义匹配。
 *   保留既有 uniq_users_phone 不动：两者语义互补（原始号唯一 vs 规范化号唯一）。
 * - 加列走 ALGORITHM=INSTANT（8.0 支持，不重建表）；加索引走
 *   ALGORITHM=INPLACE, LOCK=NONE（只需构建索引，不锁写入）。
 * - 列一律追加到表尾、不写 AFTER：AFTER 只有 8.0.29+ 才支持 INSTANT，
 *   追加表尾在所有 8.0.x 上都能走 INSTANT。
 *
 * 幂等：加列/加索引前先查 information_schema，重复执行不报错。
 */

const TABLE = 'users'
const UNIQUE_INDEX = 'uniq_users_phone_hash'

const COLUMNS: Array<{ name: string; ddl: string }> = [
  {
    name: 'phoneHash',
    ddl:
      "`phoneHash` VARCHAR(64) NULL DEFAULT NULL " +
      "COMMENT 'HMAC-SHA256(normalizePhone(phone)) 小写hex；空手机号为 NULL'",
  },
  {
    name: 'phoneHashKeyId',
    ddl:
      "`phoneHashKeyId` VARCHAR(16) NOT NULL DEFAULT '' " +
      "COMMENT '哈希口径版本（算法+规范化+密钥），当前 h1'",
  },
  {
    name: 'acquiredChannel',
    ddl:
      "`acquiredChannel` VARCHAR(32) NOT NULL DEFAULT '' " +
      "COMMENT 'AI获客渠道：douyin/xiaohongshu/tieba/wecom_group/referral/other'",
  },
  {
    name: 'acquiredCampaignId',
    ddl:
      "`acquiredCampaignId` VARCHAR(64) NOT NULL DEFAULT '' " +
      "COMMENT 'AI获客活动/内容ID'",
  },
]

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  const missing = []
  for (const column of COLUMNS) {
    if (!(await hasColumn(knex, TABLE, column.name))) missing.push(column)
  }

  if (missing.length > 0) {
    // INSTANT 加列：不重建表、不锁写入
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ${missing.map((column) => `ADD COLUMN ${column.ddl}`).join(', ')}, ` +
        'ALGORITHM=INSTANT'
    )
    console.log(
      `[migration 20261216120300] ${TABLE} 新增列：${missing.map((column) => column.name).join(', ')}`
    )
  } else {
    console.log(`[migration 20261216120300] ${TABLE} 目标列已存在，跳过加列`)
  }

  if (!(await hasIndex(knex, TABLE, UNIQUE_INDEX))) {
    await knex.raw(
      `ALTER TABLE \`${TABLE}\` ADD UNIQUE KEY \`${UNIQUE_INDEX}\` (\`phoneHash\`), ` +
        'ALGORITHM=INPLACE, LOCK=NONE'
    )
    console.log(`[migration 20261216120300] ${TABLE} 新增唯一索引 ${UNIQUE_INDEX}`)
  } else {
    console.log(`[migration 20261216120300] ${UNIQUE_INDEX} 已存在，跳过`)
  }
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216120300] down 不执行任何操作（禁止 migrate:down，必要时从 pre-migrate 快照恢复）')
}
