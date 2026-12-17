/* eslint-disable no-console -- 迁移脚本需要输出种子写入结果 */
import type { Knex } from 'knex'

/**
 * AI 获客推广链接登记表（管理端「营销与拉新 → AI 获客推广链接」）。
 *
 * 为什么只存三件签名输入：
 * - 签名串固定为 `v1|<campaignId>|<channel>|<exp>`，所以 (channel, campaignId, exp)
 *   唯一决定一条链接；签名值可每次现算，不必落库（密钥轮换也不会留下过期副本）。
 * - `exp` 用 BIGINT 存 Unix 秒，0 = 长期有效。不用 NULL：MySQL 唯一键对多个 NULL
 *   不去重，会造成「同一条链接登记多行」。
 * - 不存落地页标题/备注等展示字段：活动语义由 campaignId 表达，避免两处口径。
 *
 * 种子（9 条既有链接）：上线前运营用 growth `scripts/sign_url.py` 手工生成过
 * 3 个活动 × 3 个渠道的链接，均为不带 exp 的平台主页长期链接。这里按同一口径登记，
 * 让管理端上线即有 9 条可复制、可导出的既有链接。
 *
 * 幂等：建表前 hasTable、种子按主键去重，重复执行不报错。
 */

const TABLE = 'marketing_links'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

/** 既有 9 条链接：3 个活动 × 3 个渠道（douyin / xiaohongshu / tieba），均长期有效 */
const EXISTING_CAMPAIGNS = ['recruit-2026-12', 'submit-2026-12', 'settle-2026-12']
const EXISTING_CHANNELS = ['douyin', 'xiaohongshu', 'tieba']

function seedRows(): Array<{ id: string; channel: string; campaignId: string; exp: number }> {
  const rows: Array<{ id: string; channel: string; campaignId: string; exp: number }> = []
  for (const campaignId of EXISTING_CAMPAIGNS) {
    for (const channel of EXISTING_CHANNELS) {
      rows.push({ id: `mkl_${campaignId}_${channel}`, channel, campaignId, exp: 0 })
    }
  }
  return rows
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.charset(TABLE_CHARSET)
      table.collate(TABLE_COLLATION)

      table.string('id', 64).primary()
      // 渠道与活动同 growth 枚举/正则口径（渠道 32、campaignId 32，留 64 冗余）
      table.string('channel', 32).notNullable()
      table.string('campaignId', 64).notNullable()
      // 签名有效期（Unix 秒）；0 = 长期有效
      table.bigInteger('exp').notNullable().defaultTo(0)
      table.string('createdBy', 64).notNullable().defaultTo('')
      table.dateTime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.dateTime('updatedAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['channel', 'campaignId', 'exp'], { indexName: 'uniq_marketing_link_tuple' })
      table.index(['createdAt'], 'idx_marketing_link_created')
    })
    console.log(`[migration 20261217120000] 已创建 ${TABLE}`)
  } else {
    console.log(`[migration 20261217120000] ${TABLE} 已存在，跳过建表`)
  }

  const rows = seedRows()
  const existing = (await knex(TABLE)
    .select('id')
    .whereIn(
      'id',
      rows.map((row) => row.id)
    )) as Array<{ id: string }>
  const existingIds = new Set(existing.map((row) => row.id))
  const missing = rows
    .filter((row) => !existingIds.has(row.id))
    .map((row) => ({ ...row, createdBy: 'system' }))

  if (missing.length === 0) {
    console.log('[migration 20261217120000] 既有 9 条链接已登记，跳过种子')
    return
  }

  await knex(TABLE).insert(missing)
  console.log(`[migration 20261217120000] 写入 ${missing.length} 条既有推广链接种子`)
}

export async function down(): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用）
  console.log('[migration 20261217120000] down 不执行任何操作（禁止 migrate:down）')
}
