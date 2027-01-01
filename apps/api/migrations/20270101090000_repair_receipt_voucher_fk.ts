/* eslint-disable no-console -- 迁移脚本需要输出核对结果 */
import type { Knex } from 'knex'

/**
 * 修复 P1-A：settlement_vouchers.batchId 是按 scope 多态的引用列
 * （batch_funding → settlement_batches.id，receipt_funding → platform_receipts.id），
 * 早期 0032 给它统一建了指向 settlement_batches 的外键 fk_settlement_vouchers_batchId，
 * 会让应收凭证被判成孤儿（迁移被伪孤儿检查挡死）或写入时被外键拒绝。
 *
 * 口径：
 * - 只删除这一条错误外键，不改列、不删凭证、不回填 batchId、不动任何资金数据；
 * - 约束不存在则跳过（空库、迁移记录停在 0031、或本迁移已执行过）；
 * - 幂等：判断全部走 information_schema，可重复执行；
 * - 归属校验下沉到服务层：scope = receipt_funding 时按应收单访问权校验，
 *   scope = batch_funding 时按批次归属校验，数据库不再用外键约束多态列。
 */

const TABLE = 'settlement_vouchers'
const CONSTRAINT = 'fk_settlement_vouchers_batchId'

/** 读取该外键的引用目标；不存在返回 null */
async function readConstraint(knex: Knex): Promise<{ referencedTable: string } | null> {
  const rows = (await knex('information_schema.REFERENTIAL_CONSTRAINTS')
    .select('CONSTRAINT_NAME', 'REFERENCED_TABLE_NAME')
    .whereRaw('CONSTRAINT_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: TABLE, CONSTRAINT_NAME: CONSTRAINT })
    .limit(1)) as { REFERENCED_TABLE_NAME?: string }[]
  const row = rows[0]
  return row ? { referencedTable: row.REFERENCED_TABLE_NAME || '' } : null
}

export async function up(knex: Knex): Promise<void> {
  const existing = await readConstraint(knex)
  if (!existing) {
    console.log(`[migration 20270101090000] 未发现 ${CONSTRAINT}，跳过（无需修复）`)
    return
  }

  await knex.raw('ALTER TABLE ?? DROP FOREIGN KEY ??', [TABLE, CONSTRAINT])
  console.log(
    `[migration 20270101090000] 已删除错误外键 ${CONSTRAINT}（原指向 ${existing.referencedTable || '-'}）：` +
      `${TABLE}.batchId 按 scope 多态，不再用单一外键约束；列、索引与凭证数据均未改动`
  )
}

export async function down(_knex: Knex): Promise<void> {
  // 有意留空：该外键本身就是错误建模（多态列指向单一父表），回滚时不应恢复；
  // 恢复它会让 receipt_funding 凭证再次无法写入，且历史应收凭证无法通过外键校验。
  console.log('[migration 20270101090000] down 为空操作：不回滚该错误外键')
}
