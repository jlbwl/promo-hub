import type { Knex } from 'knex'

/**
 * 团队尾款挂账自动带入下期（P4）。
 *
 * - team_tail_settlements：补 carryInCents / carryInSourceSummary /
 *   carryoverUsedBySettlementId / carryoverUsedBySettlementNo / carryoverUsedAt；
 * - team_tail_settlement_carryover_links：挂账抵扣关联（来源单 → 抵扣单，来源唯一）。
 *
 * 幂等：建列/建表/建索引前均检查 information_schema，重复执行不报错。
 */

const HEADERS = 'team_tail_settlements'
const LINKS = 'team_tail_settlement_carryover_links'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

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
  if (!(await hasColumn(knex, table, column))) {
    await knex.raw(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`)
  }
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, HEADERS)) {
    await addColumn(
      knex,
      HEADERS,
      'carryInCents',
      "`carryInCents` BIGINT NOT NULL DEFAULT 0 COMMENT '本期抵扣的往期挂账（分）'"
    )
    await addColumn(
      knex,
      HEADERS,
      'carryInSourceSummary',
      "`carryInSourceSummary` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '抵扣来源单号与金额摘要'"
    )
    await addColumn(
      knex,
      HEADERS,
      'carryoverUsedBySettlementId',
      "`carryoverUsedBySettlementId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '本单挂账被哪张结算单抵扣'"
    )
    await addColumn(
      knex,
      HEADERS,
      'carryoverUsedBySettlementNo',
      "`carryoverUsedBySettlementNo` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '抵扣单号快照'"
    )
    await addColumn(
      knex,
      HEADERS,
      'carryoverUsedAt',
      '`carryoverUsedAt` DATETIME NULL COMMENT \'挂账被抵扣时间\''
    )
  }

  if (!(await hasTable(knex, LINKS))) {
    await knex.schema.createTable(LINKS, (table) => {
      table.charset('utf8mb4')
      table.collate('utf8mb4_unicode_ci')
      table.string('id', 100).primary()
      table.string('sourceSettlementId', 100).notNullable()
      table.string('targetSettlementId', 100).notNullable()
      table.bigint('amountCents').notNullable()
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['sourceSettlementId'], 'uniq_ttscl_source')
      table.index(['targetSettlementId'], 'idx_ttscl_target')
    })
  } else {
    // 已存在但排序规则不一致时修正（避免与 team_tail_settlements 关联报 1267）
    const rows = (await knex('information_schema.tables')
      .select('TABLE_COLLATION')
      .whereRaw('TABLE_SCHEMA = DATABASE()')
      .where({ TABLE_NAME: LINKS })
      .limit(1)) as { TABLE_COLLATION?: string }[]
    const current = rows[0]?.TABLE_COLLATION || ''
    if (current && current !== 'utf8mb4_unicode_ci') {
      await knex.raw(
        `ALTER TABLE \`${LINKS}\` CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      )
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasTable(knex, LINKS)) {
    await knex.schema.dropTable(LINKS)
  }
  for (const column of [
    'carryoverUsedAt',
    'carryoverUsedBySettlementNo',
    'carryoverUsedBySettlementId',
    'carryInSourceSummary',
    'carryInCents',
  ]) {
    if (await hasTable(knex, HEADERS) && (await hasColumn(knex, HEADERS, column))) {
      await knex.raw(`ALTER TABLE \`team_tail_settlements\` DROP COLUMN \`${column}\``)
    }
  }
}
