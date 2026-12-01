import type { Knex } from 'knex'

/**
 * 佣金结算单统一状态口径：新增 commission_settlements.paidAt。
 *
 * 口径：结算单状态以「最后一笔核销动作」为准——最后一笔是 mark_paid 才算已打款。
 * paidAt 非空 ⇔ 最后一笔动作是 mark_paid：
 * - 写入 mark_paid 时置为动作时间；
 * - 之后的 cancel / restore / reverse / offset 一律清空。
 *
 * 迁移会按历史操作流水回填：仅最后一笔动作为 mark_paid 的结算单写入 paidAt。
 * 幂等：加列前检查 information_schema，重复执行不报错。
 */

const SETTLEMENTS = 'commission_settlements'
const COLUMN = 'paidAt'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(SETTLEMENTS, COLUMN))) {
    await knex.raw(
      `ALTER TABLE \`${SETTLEMENTS}\` ADD COLUMN \`${COLUMN}\` DATETIME NULL COMMENT '最后一笔核销动作为 mark_paid 时的打款时间；撤销/冲正/抵扣时清空'`
    )
    console.log('[migration 0046] commission_settlements 新增 paidAt')
  } else {
    console.log('[migration 0046] commission_settlements.paidAt 已存在，跳过加列')
  }

  // 回填：最后一笔动作为 mark_paid 的结算单，paidAt 取该动作时间
  await knex.raw(
    `UPDATE \`${SETTLEMENTS}\` cs
     JOIN commission_settlement_operations op
       ON op.settlementId = cs.id
      AND op.action = 'mark_paid'
      AND NOT EXISTS (
        SELECT 1 FROM commission_settlement_operations x
        WHERE x.settlementId = op.settlementId
          AND x.id <> op.id
          AND (x.createdAt > op.createdAt OR (x.createdAt = op.createdAt AND x.id > op.id))
      )
     SET cs.paidAt = op.createdAt
     WHERE cs.paidAt IS NULL`
  )
  console.log('[migration 0046] 已按历史动作流水回填 paidAt')
}

export async function down(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn(SETTLEMENTS, COLUMN)) {
    await knex.raw(`ALTER TABLE \`${SETTLEMENTS}\` DROP COLUMN \`${COLUMN}\``)
    console.log('[migration 0046] 已移除 commission_settlements.paidAt')
  }
}
