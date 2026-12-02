import type { Knex } from 'knex'

/**
 * 团队尾款结算单（P1）：draft 快照。
 *
 * - team_tail_settlements：按 (sourceBatchId, teamKey) 唯一，同批次同团队只有一张单；
 * - team_tail_settlement_items：(teamSettlementId, orderId) 唯一，固化生成时点的逐单口径；
 * - team_tail_settlement_recalc_logs：draft 重算留痕（重算前后净额与操作人）。
 *
 * 幂等：建表前检查 information_schema，重复执行不报错。
 */

const HEADERS = 'team_tail_settlements'
const ITEMS = 'team_tail_settlement_items'
const RECALC_LOGS = 'team_tail_settlement_recalc_logs'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, HEADERS))) {
    await knex.schema.createTable(HEADERS, (table) => {
      table.string('id', 100).primary()
      table.string('settlementNo', 64).notNullable()
      table.string('sourceBatchId', 100).notNullable()
      table.string('managerId', 100).notNullable().defaultTo('')
      table.string('managerNameSnapshot', 200).notNullable().defaultTo('')
      table.string('teamKey', 300).notNullable()
      table.string('teamNameSnapshot', 200).notNullable().defaultTo('')
      // P1 仅 draft；后续阶段再扩展 confirmed / paid / canceled
      table.string('status', 20).notNullable().defaultTo('draft')
      // 计算口径版本，便于历史快照追溯
      table.string('calcVersion', 20).notNullable().defaultTo('v1')

      table.integer('orderCount').notNullable().defaultTo(0)
      table.integer('qualifiedCount').notNullable().defaultTo(0)
      table.integer('rejectedCount').notNullable().defaultTo(0)
      table.integer('pendingCount').notNullable().defaultTo(0)
      table.integer('exceptionCount').notNullable().defaultTo(0)

      table.bigint('qualifiedTailCents').notNullable().defaultTo(0)
      table.bigint('paidTailDeductionCents').notNullable().defaultTo(0)
      table.bigint('rejectedPaidPrepayCents').notNullable().defaultTo(0)
      table.bigint('rejectedPaidTailCents').notNullable().defaultTo(0)
      table.bigint('refundedCents').notNullable().defaultTo(0)
      table.bigint('reversalCents').notNullable().defaultTo(0)
      table.bigint('offsetRecoveredCents').notNullable().defaultTo(0)
      table.bigint('rejectedDeductionCents').notNullable().defaultTo(0)
      table.bigint('pendingTailCents').notNullable().defaultTo(0)
      table.bigint('netAmountCents').notNullable().defaultTo(0)
      // payable / carryover
      table.string('settlementDirection', 16).notNullable().defaultTo('payable')
      table.bigint('carryoverCents').notNullable().defaultTo(0)

      table.integer('recalcCount').notNullable().defaultTo(0)
      table.string('calculatedBy', 100).notNullable().defaultTo('')
      table.datetime('calculatedAt').notNullable().defaultTo(knex.fn.now())
      table.string('lastRecalculatedBy', 100).notNullable().defaultTo('')
      table.datetime('lastRecalculatedAt').nullable()
      table.string('remark', 500).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['settlementNo'], { indexName: 'uniq_tts_settlement_no' })
      table.unique(['sourceBatchId', 'teamKey'], { indexName: 'uniq_tts_batch_team' })
      table.index(['sourceBatchId'], 'idx_tts_source_batch')
      table.index(['status', 'calculatedAt'], 'idx_tts_status_calculated')
    })
  }

  if (!(await hasTable(knex, ITEMS))) {
    await knex.schema.createTable(ITEMS, (table) => {
      table.string('id', 100).primary()
      table.string('teamSettlementId', 100).notNullable()
      table.string('orderId', 100).notNullable()
      table.string('teamNameSnapshot', 200).notNullable().defaultTo('')
      table.string('productNameSnapshot', 500).notNullable().defaultTo('')
      table.string('orderStatusSnapshot', 32).notNullable().defaultTo('')
      // qualified / rejected / pending / exception
      table.string('kind', 20).notNullable()
      table.datetime('completedAtSnapshot').nullable()

      table.bigint('snapshotTailCents').notNullable().defaultTo(0)
      table.bigint('paidTailDeductionCents').notNullable().defaultTo(0)
      table.bigint('qualifiedTailCents').notNullable().defaultTo(0)
      table.bigint('paidPrepayCents').notNullable().defaultTo(0)
      table.bigint('rejectedPaidTailCents').notNullable().defaultTo(0)
      table.bigint('refundedCents').notNullable().defaultTo(0)
      table.bigint('reversalCents').notNullable().defaultTo(0)
      table.bigint('offsetRecoveredCents').notNullable().defaultTo(0)
      table.bigint('deductionCents').notNullable().defaultTo(0)
      table.bigint('netCents').notNullable().defaultTo(0)
      table.bigint('pendingTailCents').notNullable().defaultTo(0)
      // 异常原因，JSON 数组字符串；正常订单为空串
      table.string('exceptionLabels', 500).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['teamSettlementId', 'orderId'], { indexName: 'uniq_ttsi_settlement_order' })
      table.index(['orderId'], 'idx_ttsi_order')
    })
  }

  if (!(await hasTable(knex, RECALC_LOGS))) {
    await knex.schema.createTable(RECALC_LOGS, (table) => {
      table.string('id', 100).primary()
      table.string('teamSettlementId', 100).notNullable()
      table.bigint('beforeNetAmountCents').notNullable().defaultTo(0)
      table.bigint('afterNetAmountCents').notNullable().defaultTo(0)
      table.string('reason', 500).notNullable().defaultTo('')
      table.string('operatorId', 100).notNullable().defaultTo('')
      table.string('operatorName', 200).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.index(['teamSettlementId', 'createdAt'], 'idx_ttsr_settlement_created')
    })
  }
}

/**
 * 2.5：团队尾款结算表承载资金数据，回滚会销毁结算与重算流水。
 * 生产禁止自动回滚，只能从迁移前的 pre-migrate 快照恢复。
 */
export async function down(): Promise<void> {
  throw new Error(
    '[migration 0026] 团队尾款结算类迁移不可自动回滚（会销毁结算单与重算流水）；请从当日 pre-migrate 快照恢复'
  )
}
