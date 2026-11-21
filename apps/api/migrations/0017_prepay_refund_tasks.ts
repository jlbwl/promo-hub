import type { Knex } from 'knex'

/**
 * 预付款应退款任务（审核驳回触发）。
 *
 * - 审核驳回时若预付款已打款，生成一条待退款任务，金额为已打款的预付款（
 *   若尾款也已误打款则金额一并计入，备注说明构成）；
 * - 预付款尚未打款时直接作废预付，不生成任务（未出款无需退）；
 * - 核销：管理后台结算管理登记退款，写入 order_refunds 并把任务置为 refunded。
 *
 * 幂等：建表前检查 information_schema；同一订单唯一，重复审核不会产生第二条。
 * 排序规则：建表后与 orders 对齐，避免 orderId 关联时排序规则不一致。
 */

const TABLE = 'prepay_refund_tasks'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

async function tableCollation(knex: Knex, table: string): Promise<string | null> {
  const rows = (await knex('information_schema.tables')
    .select('TABLE_COLLATION')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)) as { TABLE_COLLATION?: string }[]
  return rows[0]?.TABLE_COLLATION || null
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, TABLE))) {
    await knex.schema.createTable(TABLE, (table) => {
      table.string('id', 100).primary()
      table.string('orderId', 100).notNullable()
      // 关联的预付结算单；无预付或已作废时为空
      table.string('settlementId', 100).notNullable().defaultTo('')
      table.bigint('amountCents').notNullable()
      // pending / refunded
      table.string('status', 16).notNullable().defaultTo('pending')
      // 驳回原因快照，便于核销时核对业务背景
      table.string('reason', 500).notNullable().defaultTo('')
      // 一期只有 review_reject
      table.string('source', 32).notNullable().defaultTo('review_reject')
      // 核销后写入的退款登记 ID / 退款单号
      table.string('refundId', 100).notNullable().defaultTo('')
      table.string('refundNo', 100).notNullable().defaultTo('')
      table.string('handledBy', 100).notNullable().defaultTo('')
      table.datetime('handledAt').nullable()
      table.string('createdBy', 100).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['orderId'], { indexName: 'uniq_prt_order' })
      table.index(['status', 'createdAt'], 'idx_prt_status_created')
      table.index(['orderId'], 'idx_prt_order')
    })
  }

  const target = await tableCollation(knex, 'orders')
  const current = await tableCollation(knex, TABLE)
  if (target && current && /^utf8mb4_[a-z0-9_]+$/.test(target) && current !== target) {
    await knex.raw(`ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE ${target}`, [TABLE])
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    await knex.schema.dropTable(TABLE)
  }
}
