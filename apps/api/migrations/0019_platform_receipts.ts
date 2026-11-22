import type { Knex } from 'knex'

/**
 * 平台资金台账 · 应收侧（经理 → 平台）。
 *
 * 设计要点：
 * - 只新增表，不改 settlement_batches / settlement_items 结构，也不写回旧批次；
 * - platform_receipts 以「经理 + 周期」为唯一实体，状态默认 unregistered（应缴未登记），
 *   绝不默认视为已到账；经理登记付款后为 registered，平台确认后才为 confirmed；
 * - 应缴金额 = 系统按周期内审核通过订单的推广费全额计算，落 systemDueAmountCents 快照；
 *   dueAmountCents 是当前生效值，允许管理员人工调整；
 * - 每次金额变化（人工调整 / 系统重算）都写 platform_receipt_adjustments，
 *   记录调整前后值、操作人、时间，保证可追溯；
 * - 凭证复用 settlement_vouchers（scope = receipt_funding，batchId = receiptId），
 *   沿用既有私有目录 + 鉴权下载模型，不新建凭证表；
 * - 唯一键 uniq_platform_receipts_period 防同一经理同周期重复建单；
 *   idempotencyKey 由服务端按 managerId + 周期生成，作为第二道幂等兜底。
 *
 * 幂等：建表 / 建索引前检查 information_schema，重复执行不报错。
 */

const RECEIPTS = 'platform_receipts'
const ADJUSTMENTS = 'platform_receipt_adjustments'
const ORDERS_MANAGER_REVIEWED_INDEX = 'idx_orders_manager_reviewed'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

async function createReceiptsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(RECEIPTS, (table) => {
    table.string('id', 100).primary()
    table.string('receiptNo', 64).notNullable()
    table.string('managerId', 100).notNullable().defaultTo('')
    table.string('managerNameSnapshot', 200).notNullable().defaultTo('')
    table.string('teamName', 100).notNullable().defaultTo('')
    // 周期：闭区间，按业务日（YYYY-MM-DD）比较
    table.date('periodStart').notNullable()
    table.date('periodEnd').notNullable()
    // 周期键，便于幂等与人工排查：2026-11-01_2026-11-30
    table.string('periodKey', 32).notNullable()
    // 系统按订单推广费全额算出的应缴金额（最近一次计算快照）
    table.bigint('systemDueAmountCents').notNullable().defaultTo(0)
    // 当前生效应缴金额（可能被管理员人工调整）
    table.bigint('dueAmountCents').notNullable().defaultTo(0)
    // 计算时纳入的订单数，便于核对口径
    table.integer('orderCount').notNullable().defaultTo(0)
    // unregistered（应缴未登记）/ registered（已登记待确认）/ confirmed（已确认到账）
    table.string('status', 32).notNullable().defaultTo('unregistered')
    // 经理登记的实付金额；未登记时为 NULL，不能与 0 混淆
    table.bigint('paidAmountCents').nullable()
    table.string('paidAccount', 200).notNullable().defaultTo('')
    table.string('paidVoucherNo', 100).notNullable().defaultTo('')
    table.string('voucherId', 100).notNullable().defaultTo('')
    table.string('registeredBy', 100).notNullable().defaultTo('')
    table.datetime('registeredAt').nullable()
    table.string('confirmedBy', 100).notNullable().defaultTo('')
    table.datetime('confirmedAt').nullable()
    // 复核备注：驳回原因 / 确认备注
    table.string('reviewRemark', 500).notNullable().defaultTo('')
    table.string('remark', 500).notNullable().defaultTo('')
    table.string('idempotencyKey', 120).notNullable()
    table.string('createdBy', 100).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    table.integer('version').notNullable().defaultTo(1)

    table.unique(['receiptNo'], { indexName: 'uniq_platform_receipts_no' })
    table.unique(['managerId', 'periodStart', 'periodEnd'], {
      indexName: 'uniq_platform_receipts_period',
    })
    table.unique(['idempotencyKey'], { indexName: 'uniq_platform_receipts_idempotency' })
    table.index(['managerId', 'periodStart'], 'idx_platform_receipts_manager_period')
    table.index(['status', 'createdAt'], 'idx_platform_receipts_status_created')
  })
}

async function createAdjustmentsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(ADJUSTMENTS, (table) => {
    table.string('id', 100).primary()
    table.string('receiptId', 100).notNullable()
    table.bigint('fromAmountCents').notNullable()
    table.bigint('toAmountCents').notNullable()
    // manual（人工调整）/ recalculate（系统重算）
    table.string('source', 32).notNullable().defaultTo('manual')
    table.string('operatorId', 100).notNullable().defaultTo('')
    table.string('operatorName', 200).notNullable().defaultTo('')
    table.string('remark', 500).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.index(['receiptId', 'createdAt'], 'idx_pra_receipt_created')
  })
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, RECEIPTS))) {
    await createReceiptsTable(knex)
  }
  if (!(await hasTable(knex, ADJUSTMENTS))) {
    await createAdjustmentsTable(knex)
  }

  // 应缴计算按 (managerId, reviewedAt) 过滤，补索引避免全表扫
  if (!(await hasIndex(knex, 'orders', ORDERS_MANAGER_REVIEWED_INDEX))) {
    await knex.schema.alterTable('orders', (table) => {
      table.index(['managerId', 'reviewedAt'], ORDERS_MANAGER_REVIEWED_INDEX)
    })
  }

  console.log(
    '[migration 0019] 应收侧收款载体已就绪：platform_receipts / platform_receipt_adjustments'
  )
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, 'orders', ORDERS_MANAGER_REVIEWED_INDEX)) {
    await knex.schema.alterTable('orders', (table) => {
      table.dropIndex(['managerId', 'reviewedAt'], ORDERS_MANAGER_REVIEWED_INDEX)
    })
  }
  for (const table of [ADJUSTMENTS, RECEIPTS]) {
    if (await hasTable(knex, table)) {
      await knex.schema.dropTable(table)
    }
  }
}
