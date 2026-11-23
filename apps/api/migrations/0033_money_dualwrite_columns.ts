import type { Knex } from 'knex'

/**
 * 金额双写列（可空，历史行不回填）。
 *
 * 老表：新增 *Cents 镜像（写元时同步写分，读取以分为准）；
 * 结算域：新增元镜像（写分时同步写元，读取仍以分为准）。
 */

interface ColumnSpec {
  table: string
  column: string
  /** MySQL 列定义 */
  ddl: string
}

const COLUMNS: ColumnSpec[] = [
  // 老表：元 → 分镜像
  { table: 'products', column: 'priceCents', ddl: 'BIGINT NULL' },
  { table: 'cart', column: 'productPriceCents', ddl: 'BIGINT NULL' },
  { table: 'orders', column: 'productPriceCents', ddl: 'BIGINT NULL' },
  { table: 'commissions', column: 'amountCents', ddl: 'BIGINT NULL' },

  // 结算域：分 → 元镜像
  { table: 'commission_snapshots', column: 'productPrice', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'commission_snapshots', column: 'prepayAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'commission_snapshots', column: 'tailAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'commission_settlements', column: 'amount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_items', column: 'grossAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_items', column: 'fee', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_items', column: 'payableAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_items', column: 'paidAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_items', column: 'adjustedAmount', ddl: 'DECIMAL(12,2) NULL' },
  { table: 'settlement_batches', column: 'totalPayable', ddl: 'DECIMAL(14,2) NULL' },
  { table: 'settlement_batches', column: 'fundingAmount', ddl: 'DECIMAL(14,2) NULL' },
  { table: 'team_tail_settlements', column: 'netAmount', ddl: 'DECIMAL(14,2) NULL' },
]

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  const created: string[] = []
  const skipped: string[] = []

  for (const spec of COLUMNS) {
    const key = `${spec.table}.${spec.column}`
    if (await hasColumn(knex, spec.table, spec.column)) {
      skipped.push(key)
      continue
    }
    // 标识符来自上方常量白名单，且仅接受安全字符
    if (!/^[A-Za-z_]+$/.test(spec.table) || !/^[A-Za-z_]+$/.test(spec.column)) {
      throw new Error(`[migration 0033] 非法标识符：${key}`)
    }
    await knex.raw(`ALTER TABLE \`${spec.table}\` ADD COLUMN \`${spec.column}\` ${spec.ddl}`)
    created.push(key)
  }

  console.log(
    `[migration 0033] 新增双写列 ${created.length} 个${created.length ? `：${created.join(', ')}` : ''}；` +
      `跳过已存在 ${skipped.length} 个`
  )
}

export async function down(knex: Knex): Promise<void> {
  const dropped: string[] = []
  for (const spec of [...COLUMNS].reverse()) {
    if (!(await hasColumn(knex, spec.table, spec.column))) continue
    await knex.raw(`ALTER TABLE \`${spec.table}\` DROP COLUMN \`${spec.column}\``)
    dropped.push(`${spec.table}.${spec.column}`)
  }
  console.log(`[migration 0033] 回滚删除双写列 ${dropped.length} 个`)
}
