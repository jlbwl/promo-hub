import type { Knex } from 'knex'

/**
 * 团队尾款结算：预付未打款并入尾款的留痕字段。
 *
 * 背景：审核合格但预付从未打款的订单，快照仍是「预付 + 尾款」拆分；
 * 团队尾款只按 snapshotTailCents 结算会导致少付。
 * 口径：生成团队尾款快照时若预付未实际打款（无流水 / 待打款 / 已作废 / 已冲正），
 * 把快照预付金额并入尾款，并在明细记录：
 * - snapshotPrepayCents：快照预付金额（下单时固化，0 = 产品本就不预付）；
 * - prepayRolledIntoTailCents：本次并入尾款的未打款预付金额（> 0 即「0 预付订单」）；
 * - prepayStatus：生成快照时的预付阶段状态（none/pending/paid/canceled/reversed/offset）；
 * 单头同步累计 prepayRolledIntoTailCents，便于整单审计。
 *
 * 幂等：加列前检查 information_schema，重复执行不报错。
 */

const HEADERS = 'team_tail_settlements'
const ITEMS = 'team_tail_settlement_items'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function addColumn(
  knex: Knex,
  table: string,
  column: string,
  ddl: string
): Promise<void> {
  if (await hasColumn(knex, table, column)) return
  await knex.raw(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`)
  console.log(`[migration 20261215220000] ${table}.${column} 已新增`)
}

export async function up(knex: Knex): Promise<void> {
  await addColumn(
    knex,
    HEADERS,
    'prepayRolledIntoTailCents',
    "`prepayRolledIntoTailCents` BIGINT NOT NULL DEFAULT 0 COMMENT '合格单未打款预付并入尾款合计（分）'"
  )
  await addColumn(
    knex,
    ITEMS,
    'snapshotPrepayCents',
    "`snapshotPrepayCents` BIGINT NOT NULL DEFAULT 0 COMMENT '快照预付金额（分），0=产品本就不预付'"
  )
  await addColumn(
    knex,
    ITEMS,
    'prepayRolledIntoTailCents',
    "`prepayRolledIntoTailCents` BIGINT NOT NULL DEFAULT 0 COMMENT '未打款预付并入尾款的金额（分），>0 即 0 预付订单'"
  )
  await addColumn(
    knex,
    ITEMS,
    'prepayStatus',
    "`prepayStatus` VARCHAR(16) NOT NULL DEFAULT '' COMMENT '生成快照时预付阶段状态：none/pending/paid/canceled/reversed/offset'"
  )
}

export async function down(knex: Knex): Promise<void> {
  for (const [table, column] of [
    [HEADERS, 'prepayRolledIntoTailCents'],
    [ITEMS, 'snapshotPrepayCents'],
    [ITEMS, 'prepayRolledIntoTailCents'],
    [ITEMS, 'prepayStatus'],
  ] as const) {
    if (await hasColumn(knex, table, column)) {
      await knex.raw(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\``)
      console.log(`[migration 20261215220000] ${table}.${column} 已移除`)
    }
  }
}
