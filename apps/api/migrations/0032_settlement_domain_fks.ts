/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * C3：为结算域、佣金、快照、购物车补外键。
 *
 * 口径：
 * - 只覆盖巡检确认「零孤儿、零空串、引用列与被引用列类型/排序规则一致」的列；
 * - 多态字段（orders.userId/productId、commission_settlements.commissionId、
 *   operation_logs.adminId、settlement_vouchers.itemId）与 customers 相关不加，继续逻辑校验；
 * - settlement_vouchers.batchId 不加：该列按 scope 多态，scope = 'batch_funding' 时指向
 *   settlement_batches.id，scope = 'receipt_funding' 时指向 platform_receipts.id，
 *   单一外键会把应收凭证判成孤儿（历史库直接迁移失败）或直接拒绝写入，归属改由服务层
 *   scope + 应收单访问权 + 批次归属校验兜住；
 * - orders.managerId 不加：经理删除流程先删 managers 再回写订单，会被外键挡死；
 * - orders.payoutBatchId 不加：测试数据清理脚本先删批次再删订单。
 *
 * 幂等：每个约束先查 information_schema.TABLE_CONSTRAINTS，已存在则跳过；
 * 加约束前逐个校验类型/排序规则与孤儿、空串，任一不满足直接抛错中止。
 * MySQL DDL 隐式提交，中途失败后重跑本迁移可继续补齐剩余约束。
 */

interface FkSpec {
  /** 约束名，fk_<child>_<column> */
  name: string
  child: string
  column: string
  parent: string
  parentColumn: string
  onDelete: 'RESTRICT' | 'CASCADE'
}

const FKS: FkSpec[] = [
  { name: 'fk_commissions_orderId', child: 'commissions', column: 'orderId', parent: 'orders', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_commissions_userId', child: 'commissions', column: 'userId', parent: 'users', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_commissions_managerId', child: 'commissions', column: 'managerId', parent: 'managers', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_commission_snapshots_orderId', child: 'commission_snapshots', column: 'orderId', parent: 'orders', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_commission_snapshots_productId', child: 'commission_snapshots', column: 'productId', parent: 'products', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_cart_userId', child: 'cart', column: 'userId', parent: 'users', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_cart_productId', child: 'cart', column: 'productId', parent: 'products', parentColumn: 'id', onDelete: 'CASCADE' },
  { name: 'fk_commission_settlements_orderId', child: 'commission_settlements', column: 'orderId', parent: 'orders', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_settlement_items_batchId', child: 'settlement_items', column: 'batchId', parent: 'settlement_batches', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_settlement_items_orderId', child: 'settlement_items', column: 'orderId', parent: 'orders', parentColumn: 'id', onDelete: 'RESTRICT' },
  // settlement_vouchers.batchId 按 scope 多态（batch_funding → settlement_batches、receipt_funding
  // → platform_receipts），不能设单一外键：否则 receipt_funding 凭证会被判成孤儿而阻断迁移，
  // 或写入时被外键拒绝。此处有意不建，归属由服务层 scope + 访问权校验兜住。
  { name: 'fk_team_tail_settlements_sourceBatchId', child: 'team_tail_settlements', column: 'sourceBatchId', parent: 'settlement_batches', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_ttsi_teamSettlementId', child: 'team_tail_settlement_items', column: 'teamSettlementId', parent: 'team_tail_settlements', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_ttsi_orderId', child: 'team_tail_settlement_items', column: 'orderId', parent: 'orders', parentColumn: 'id', onDelete: 'RESTRICT' },
  { name: 'fk_ttsa_teamSettlementId', child: 'team_tail_settlement_adjustments', column: 'teamSettlementId', parent: 'team_tail_settlements', parentColumn: 'id', onDelete: 'RESTRICT' },
]

interface ColumnMetaRow {
  TABLE_NAME: string
  COLUMN_NAME: string
  COLUMN_TYPE: string
  COLLATION_NAME: string | null
  IS_NULLABLE: string
}

interface CountRow {
  nulls: number | string | null
  empties: number | string | null
  orphans: number | string | null
}

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function hasConstraint(knex: Knex, table: string, name: string): Promise<boolean> {
  const rows = await knex('information_schema.TABLE_CONSTRAINTS')
    .select('CONSTRAINT_NAME')
    .whereRaw('CONSTRAINT_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, CONSTRAINT_NAME: name })
    .limit(1)
  return rows.length > 0
}

async function columnMeta(knex: Knex, table: string, column: string): Promise<ColumnMetaRow | null> {
  const rows = (await knex('information_schema.columns')
    .select('TABLE_NAME', 'COLUMN_NAME', 'COLUMN_TYPE', 'COLLATION_NAME', 'IS_NULLABLE')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)) as ColumnMetaRow[]
  return rows[0] ?? null
}

/** 加约束前校验：引用列与被引用列类型、排序规则必须完全一致 */
async function assertColumnsCompatible(knex: Knex, fk: FkSpec): Promise<void> {
  const child = await columnMeta(knex, fk.child, fk.column)
  const parent = await columnMeta(knex, fk.parent, fk.parentColumn)
  if (!child || !parent) {
    throw new Error(`[migration 0032] 列不存在：${fk.child}.${fk.column} 或 ${fk.parent}.${fk.parentColumn}`)
  }
  if (child.COLUMN_TYPE !== parent.COLUMN_TYPE || (child.COLLATION_NAME || '') !== (parent.COLLATION_NAME || '')) {
    throw new Error(
      `[migration 0032] 类型/排序规则不一致：${fk.child}.${fk.column}(${child.COLUMN_TYPE}/${child.COLLATION_NAME || '-'}) ` +
        `vs ${fk.parent}.${fk.parentColumn}(${parent.COLUMN_TYPE}/${parent.COLLATION_NAME || '-'})`
    )
  }
}

/** 加约束前校验：孤儿与空串哨兵必须为 0（NULL 允许，外键不校验 NULL） */
async function assertNoDangling(knex: Knex, fk: FkSpec): Promise<void> {
  const sql = `
    SELECT
      SUM(CASE WHEN c.?? IS NULL THEN 1 ELSE 0 END) AS nulls,
      SUM(CASE WHEN c.?? = '' THEN 1 ELSE 0 END) AS empties,
      SUM(CASE WHEN c.?? IS NOT NULL AND c.?? <> '' AND p.?? IS NULL THEN 1 ELSE 0 END) AS orphans
    FROM ?? c
    LEFT JOIN ?? p ON p.?? = c.??
  `
  const [rows] = (await knex.raw(sql, [
    fk.column,
    fk.column,
    fk.column,
    fk.column,
    fk.parentColumn,
    fk.child,
    fk.parent,
    fk.parentColumn,
    fk.column,
  ])) as [CountRow[], unknown]

  const row = rows[0]
  const empties = Number(row?.empties ?? 0)
  const orphans = Number(row?.orphans ?? 0)
  if (empties > 0 || orphans > 0) {
    throw new Error(
      `[migration 0032] 拒绝加约束 ${fk.name}：${fk.child}.${fk.column} 存在空串 ${empties} 行、孤儿 ${orphans} 行`
    )
  }
  const nulls = Number(row?.nulls ?? 0)
  console.log(
    `[migration 0032] 校验通过 ${fk.name}：NULL ${nulls} 行、空串 ${empties} 行、孤儿 ${orphans} 行`
  )
}

export async function up(knex: Knex): Promise<void> {
  const created: string[] = []
  const skipped: string[] = []

  for (const fk of FKS) {
    if (await hasConstraint(knex, fk.child, fk.name)) {
      skipped.push(fk.name)
      continue
    }
    if (!(await hasTable(knex, fk.child)) || !(await hasTable(knex, fk.parent))) {
      throw new Error(`[migration 0032] 表不存在：${fk.child} 或 ${fk.parent}`)
    }

    await assertColumnsCompatible(knex, fk)
    await assertNoDangling(knex, fk)

    await knex.schema.alterTable(fk.child, (table) => {
      table.foreign(fk.column, fk.name).references(fk.parentColumn).inTable(fk.parent).onDelete(fk.onDelete).onUpdate('RESTRICT')
    })
    created.push(fk.name)
  }

  console.log(
    `[migration 0032] 新增外键 ${created.length} 个${created.length ? `：${created.join(', ')}` : ''}；` +
      `跳过已存在 ${skipped.length} 个${skipped.length ? `：${skipped.join(', ')}` : ''}`
  )
}

export async function down(knex: Knex): Promise<void> {
  const dropped: string[] = []
  for (const fk of [...FKS].reverse()) {
    if (!(await hasConstraint(knex, fk.child, fk.name))) continue
    await knex.schema.alterTable(fk.child, (table) => {
      table.dropForeign([fk.column], fk.name)
    })
    dropped.push(fk.name)
  }
  console.log(`[migration 0032] 回滚删除外键 ${dropped.length} 个${dropped.length ? `：${dropped.join(', ')}` : ''}`)
}
