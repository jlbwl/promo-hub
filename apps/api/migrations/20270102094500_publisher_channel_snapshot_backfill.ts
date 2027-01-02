/* eslint-disable no-console -- 迁移脚本需要输出回填结果 */
import type { Knex } from 'knex'

const TARGETS = [
  { table: 'product_listing_requests', column: 'managerName' },
  { table: 'settlement_batches', column: 'managerNameSnapshot' },
  { table: 'platform_receipts', column: 'managerNameSnapshot' },
  { table: 'team_tail_settlements', column: 'managerNameSnapshot' },
] as const

const PLATFORM_RECEIPT_TABLES = ['platform_receipts', 'platform_receipt_adjustments'] as const

/**
 * 将上架审核与结算记录中的团队放单旧名称同步为 managers.name 当前值。
 *
 * 20270102093000 已先修正经理账号主表，本迁移只回填该身份的展示名快照；
 * 不修改金额、状态、订单归属、团队名称或普通渠道经理的历史快照。
 * 生产应收域早期继承过 0900_ai_ci，managerId 与 unicode_ci 的 publisher_profiles
 * 关联会触发 1267；先统一应收主表及调整表，避免只修迁移而遗留运行时 JOIN 隐患。
 */
export async function up(knex: Knex): Promise<void> {
  for (const table of PLATFORM_RECEIPT_TABLES) {
    await knex.raw('ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [
      table,
    ])
  }

  let affectedTotal = 0
  for (const target of TARGETS) {
    const result = await knex.raw(
      `UPDATE ${target.table} AS r
       JOIN publisher_profiles AS p ON p.managerId = r.managerId
       JOIN managers AS m ON m.id = p.managerId
          SET r.${target.column} = m.name, r.updatedAt = NOW()
        WHERE m.name <> ''`
    )
    affectedTotal += Number((result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows || 0)
  }
  console.log(`[migration 20270102094500] 已同步 ${affectedTotal} 行团队放单渠道展示名快照`)
}

export async function down(): Promise<void> {
  // 展示名回填不可逆；仓库约定 migrate:down 已禁用。
  console.log('[migration 20270102094500] 团队放单渠道展示名快照回填不回滚')
}
