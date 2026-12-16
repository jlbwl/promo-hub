/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 给 `lead_source.phoneEnc` 补列注释，把留资页的三条保留承诺钉在列上。
 *
 * 背景：180 天保留的**执行体**是 `apps/api/scripts/lead-pii-cleanup.ts`（系统 cron 每日跑），
 * 注册路径另在 `backfillLeadRegistered` 内即清。列注释是最靠近数据的一层说明，
 * 避免后续有人只看到字段、看不到口径又写回密文。
 *
 * 口径（与 docs/运维/AI获客系统运维交接.md §7 一致）：
 * - 已注册（promoUserId 非空）→ 即刻清空，保留 phoneHash/phoneTail；
 * - 未注册且 createdAt 超 180 天 → 整行删除（连 hash 不留）；
 * - 已撤回（consentRevokedAt 非空）→ 清空 phoneEnc/phoneHash/phoneTail/consentIp/UA，保留骨架行。
 *
 * 幂等：只改列注释，不改类型；已是目标注释则跳过。类型必须与建表时一致（VARCHAR(255) NULL），
 * 否则 MODIFY 会顺带改类型。
 */

const TABLE = 'lead_source'
const COLUMN = 'phoneEnc'
const COLUMN_TYPE = 'VARCHAR(255) NULL DEFAULT NULL'
const COMMENT =
  'AES-256-GCM 密文：已注册即刻清空；未注册满 180 天整行删除；撤回当次清空；由 lead-pii-cleanup 每日兜底'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
    console.log(`[migration 20261216150000] ${TABLE} 不存在，跳过列注释`)
    return
  }

  const rows = await knex('information_schema.columns')
    .select('COLUMN_COMMENT')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: TABLE, COLUMN_NAME: COLUMN })
    .limit(1)
  const current = (rows[0] as { COLUMN_COMMENT?: string } | undefined)?.COLUMN_COMMENT ?? ''
  if (current === COMMENT) {
    console.log(`[migration 20261216150000] ${TABLE}.${COLUMN} 注释已是目标值，跳过`)
    return
  }

  await knex.raw(
    `ALTER TABLE \`${TABLE}\` MODIFY COLUMN \`${COLUMN}\` ${COLUMN_TYPE} COMMENT '${COMMENT}'`
  )
  console.log(`[migration 20261216150000] 已更新 ${TABLE}.${COLUMN} 列注释`)
}

export async function down(knex: Knex): Promise<void> {
  // 与仓库约定一致：down 不执行（migrate:down 已被禁用），此处仅保留可读性
  console.log('[migration 20261216150000] down 不执行任何操作（禁止 migrate:down）')
}
