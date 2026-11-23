import type { Knex } from 'knex'

/**
 * 团队尾款结算单确认与打款（P2）。
 *
 * - team_tail_settlements：补确认人/时间、打款人/时间/金额、凭证、挂账说明；
 * - team_tail_settlement_items：补回写的尾款流水 ID 与结案的应退任务 ID；
 * - prepay_refund_tasks：补团队结算单关联与结案说明（status 增加 offset）；
 * - team_tail_settlement_deduction_logs：驳回单扣减结案审计。
 *
 * 幂等：建列/建索引/建表前均检查 information_schema，重复执行不报错。
 */

const HEADERS = 'team_tail_settlements'
const ITEMS = 'team_tail_settlement_items'
const REFUND_TASKS = 'prepay_refund_tasks'
const DEDUCTION_LOGS = 'team_tail_settlement_deduction_logs'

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

async function hasIndex(knex: Knex, table: string, indexName: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: indexName })
    .limit(1)
  return rows.length > 0
}

async function addColumnIfMissing(
  knex: Knex,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  if (await hasColumn(knex, table, column)) return
  await knex.raw(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`)
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, HEADERS)) {
    await addColumnIfMissing(
      knex,
      HEADERS,
      'confirmedBy',
      "`confirmedBy` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '确认人'"
    )
    await addColumnIfMissing(knex, HEADERS, 'confirmedAt', '`confirmedAt` DATETIME NULL COMMENT \'确认时间\'')
    await addColumnIfMissing(
      knex,
      HEADERS,
      'paidBy',
      "`paidBy` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '打款登记人'"
    )
    await addColumnIfMissing(knex, HEADERS, 'paidAt', '`paidAt` DATETIME NULL COMMENT \'打款时间\'')
    await addColumnIfMissing(
      knex,
      HEADERS,
      'paidAmountCents',
      "`paidAmountCents` BIGINT NOT NULL DEFAULT 0 COMMENT '实际打款金额（分）'"
    )
    await addColumnIfMissing(
      knex,
      HEADERS,
      'voucherId',
      "`voucherId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '团队打款凭证 ID'"
    )
    await addColumnIfMissing(
      knex,
      HEADERS,
      'voucherNo',
      "`voucherNo` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '打款流水号'"
    )
    await addColumnIfMissing(
      knex,
      HEADERS,
      'payRemark',
      "`payRemark` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '打款备注'"
    )
    await addColumnIfMissing(
      knex,
      HEADERS,
      'carryoverMemo',
      "`carryoverMemo` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '挂账结转说明'"
    )
    await addColumnIfMissing(
      knex,
      HEADERS,
      'carryoverStatus',
      "`carryoverStatus` VARCHAR(20) NOT NULL DEFAULT '' COMMENT '挂账状态：pending/空'"
    )

    if (!(await hasIndex(knex, HEADERS, 'idx_tts_status_confirmed'))) {
      await knex.schema.alterTable(HEADERS, (table) => {
        table.index(['status', 'confirmedAt'], 'idx_tts_status_confirmed')
      })
    }
    if (!(await hasIndex(knex, HEADERS, 'idx_tts_paid_at'))) {
      await knex.schema.alterTable(HEADERS, (table) => {
        table.index(['paidAt'], 'idx_tts_paid_at')
      })
    }
  }

  if (await hasTable(knex, ITEMS)) {
    await addColumnIfMissing(
      knex,
      ITEMS,
      'commissionSettlementId',
      "`commissionSettlementId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '回写的尾款结算流水 ID'"
    )
    await addColumnIfMissing(
      knex,
      ITEMS,
      'prepayRefundTaskId',
      "`prepayRefundTaskId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '结案的预付应退任务 ID'"
    )
    if (!(await hasIndex(knex, ITEMS, 'idx_ttsi_commission_settlement'))) {
      await knex.schema.alterTable(ITEMS, (table) => {
        table.index(['commissionSettlementId'], 'idx_ttsi_commission_settlement')
      })
    }
  }

  if (await hasTable(knex, REFUND_TASKS)) {
    await addColumnIfMissing(
      knex,
      REFUND_TASKS,
      'teamSettlementId',
      "`teamSettlementId` VARCHAR(100) NOT NULL DEFAULT '' COMMENT '抵扣结案的团队尾款结算单 ID'"
    )
    await addColumnIfMissing(
      knex,
      REFUND_TASKS,
      'handledRemark',
      "`handledRemark` VARCHAR(500) NOT NULL DEFAULT '' COMMENT '结案说明'"
    )
    if (!(await hasIndex(knex, REFUND_TASKS, 'idx_prt_team_settlement'))) {
      await knex.schema.alterTable(REFUND_TASKS, (table) => {
        table.index(['teamSettlementId'], 'idx_prt_team_settlement')
      })
    }
  }

  if (!(await hasTable(knex, DEDUCTION_LOGS))) {
    await knex.schema.createTable(DEDUCTION_LOGS, (table) => {
      table.string('id', 100).primary()
      table.string('teamSettlementId', 100).notNullable()
      table.string('orderId', 100).notNullable()
      table.bigint('deductionCents').notNullable().defaultTo(0)
      table.string('prepayRefundTaskId', 100).notNullable().defaultTo('')
      // pending / refunded / offset / none
      table.string('taskStatus', 20).notNullable().defaultTo('none')
      table.string('remark', 500).notNullable().defaultTo('')
      table.string('operatorId', 100).notNullable().defaultTo('')
      table.string('operatorName', 200).notNullable().defaultTo('')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

      table.unique(['teamSettlementId', 'orderId'], {
        indexName: 'uniq_ttsdl_settlement_order',
      })
      table.index(['teamSettlementId', 'createdAt'], 'idx_ttsdl_settlement_created')
      table.index(['orderId'], 'idx_ttsdl_order')
    })
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasTable(knex, DEDUCTION_LOGS)) {
    await knex.schema.dropTable(DEDUCTION_LOGS)
  }

  if (await hasTable(knex, REFUND_TASKS)) {
    if (await hasIndex(knex, REFUND_TASKS, 'idx_prt_team_settlement')) {
      await knex.schema.alterTable(REFUND_TASKS, (table) => {
        table.dropIndex(['teamSettlementId'], 'idx_prt_team_settlement')
      })
    }
    for (const column of ['handledRemark', 'teamSettlementId']) {
      if (await hasColumn(knex, REFUND_TASKS, column)) {
        await knex.raw(`ALTER TABLE \`${REFUND_TASKS}\` DROP COLUMN \`${column}\``)
      }
    }
  }

  if (await hasTable(knex, ITEMS)) {
    if (await hasIndex(knex, ITEMS, 'idx_ttsi_commission_settlement')) {
      await knex.schema.alterTable(ITEMS, (table) => {
        table.dropIndex(['commissionSettlementId'], 'idx_ttsi_commission_settlement')
      })
    }
    for (const column of ['prepayRefundTaskId', 'commissionSettlementId']) {
      if (await hasColumn(knex, ITEMS, column)) {
        await knex.raw(`ALTER TABLE \`${ITEMS}\` DROP COLUMN \`${column}\``)
      }
    }
  }

  if (await hasTable(knex, HEADERS)) {
    for (const indexName of ['idx_tts_paid_at', 'idx_tts_status_confirmed']) {
      if (await hasIndex(knex, HEADERS, indexName)) {
        const columns = indexName === 'idx_tts_paid_at' ? ['paidAt'] : ['status', 'confirmedAt']
        await knex.schema.alterTable(HEADERS, (table) => {
          table.dropIndex(columns, indexName)
        })
      }
    }
    for (const column of [
      'carryoverStatus',
      'carryoverMemo',
      'payRemark',
      'voucherNo',
      'voucherId',
      'paidAmountCents',
      'paidAt',
      'paidBy',
      'confirmedAt',
      'confirmedBy',
    ]) {
      if (await hasColumn(knex, HEADERS, column)) {
        await knex.raw(`ALTER TABLE \`${HEADERS}\` DROP COLUMN \`${column}\``)
      }
    }
  }
}
