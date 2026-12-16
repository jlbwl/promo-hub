/* eslint-disable no-console -- 迁移脚本需要输出执行结果 */
import type { Knex } from 'knex'

/**
 * AI 获客渠道 ROI 看板：lead_source 聚合覆盖索引。
 *
 * 依据（聚合接口的固定访问路径）：
 * - 三个聚合查询都是 `WHERE createdAt >= ? AND createdAt < ?` 的自然日范围扫描，
 *   再按 channel / channel+campaignId / 日期 分组，并对 consentRevokedAt、firstTouch、
 *   promoUserId 做 SUM(CASE ...)；
 * - 已撤回行必须与有效行同批扫描（要单独计数），因此不能让 consentRevokedAt 前导，
 *   否则 `IS NULL` 过滤会漏掉撤回计数；
 * - 按 (createdAt, 其余统计列) 建覆盖索引后，范围扫描与聚合只读索引不回表（index-only），
 *   上线后即便线索量增长也不会退化成全表扫描。
 *
 * 列表查询同为 createdAt 范围 + 倒序，可直接复用该索引的最左前缀。
 * 幂等：索引已存在时跳过。
 */

const TABLE = 'lead_source'
const INDEX = 'idx_lead_source_roi_time'

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
    console.log(`[migration 20261216140000] ${TABLE} 不存在，跳过索引创建`)
    return
  }

  if (await hasIndex(knex, TABLE, INDEX)) {
    console.log(`[migration 20261216140000] ${INDEX} 已存在，跳过`)
    return
  }

  await knex.raw(
    `ALTER TABLE \`${TABLE}\` ADD INDEX \`${INDEX}\` ` +
      '(`createdAt`, `consentRevokedAt`, `channel`, `campaignId`, `firstTouch`, `promoUserId`), ' +
      'ALGORITHM=INPLACE, LOCK=NONE'
  )
  console.log(`[migration 20261216140000] ${TABLE} 新增 ROI 聚合覆盖索引 ${INDEX}`)
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用）
  console.log('[migration 20261216140000] down 不执行任何操作（禁止 migrate:down）')
}
