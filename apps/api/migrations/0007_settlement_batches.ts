import type { Knex } from 'knex'

/**
 * 一期「线下结算记账闭环」：结算批次 / 批次明细 / 付款凭证 三张表，
 * 以及 orders.payoutBatchId 关联列。
 *
 * 幂等：所有建表、加列、建索引前都查 information_schema，重复执行不报错。
 *
 * 关键约束（缺一不可，否则会出现重复结算）：
 * - settlement_items 唯一索引 (orderId, active)：同一订单同时只能占用一个活动批次。
 *   MySQL 唯一索引允许多个 NULL，因此「释放」时把 active 置 NULL（而不是 0），
 *   这样同一订单可以保留多条历史明细、但最多一条 active=1。
 * - settlement_batches 唯一索引 idempotencyKey：创建批次幂等。
 * - settlement_items 唯一索引 (batchId, orderId)：同批次不重复。
 * - settlement_vouchers 唯一索引 (scope, batchId, itemId, fileHash)：凭证去重。
 *   注意 itemId 用 NOT NULL DEFAULT ''，避免 NULL 使唯一索引失效。
 *
 * 存量数据：不改任何订单的状态与金额；历史 settled/pending_payment 订单的
 * payoutBatchId 保持 NULL，按「历史线下结算」处理。
 *
 * 二期预留列（本期不启用）：accountingPeriod、isBackfill、adjustedAmountCents、
 * confirmedAt、approvalStatus/approvedBy/approvedAt。
 */

const BATCHES = 'settlement_batches'
const ITEMS = 'settlement_items'
const VOUCHERS = 'settlement_vouchers'
const ORDERS_PAYOUT_INDEX = 'idx_orders_payout_batch'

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

async function createBatchesTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(BATCHES, (table) => {
    table.string('id', 100).primary()
    table.string('batchNo', 64).notNullable()
    table.string('managerId', 100).notNullable().defaultTo('')
    table.string('managerNameSnapshot', 200).notNullable().defaultTo('')
    table.string('status', 32).notNullable().defaultTo('pending_funding')
    table.bigint('totalPayableCents').notNullable().defaultTo(0)
    table.integer('itemCount').notNullable().defaultTo(0)
    table.integer('paidItemCount').notNullable().defaultTo(0)
    table.integer('confirmedItemCount').notNullable().defaultTo(0)
    table.bigint('fundingAmountCents').nullable()
    table.string('fundingAccount', 200).notNullable().defaultTo('')
    table.string('fundingVoucherNo', 100).notNullable().defaultTo('')
    table.string('fundingRegisteredBy', 100).notNullable().defaultTo('')
    table.datetime('fundingRegisteredAt').nullable()
    table.string('fundingConfirmedBy', 100).nullable()
    table.datetime('fundingConfirmedAt').nullable()
    table.string('fundingReviewRemark', 500).notNullable().defaultTo('')
    table.string('idempotencyKey', 100).notNullable()
    table.string('requestHash', 64).notNullable().defaultTo('')
    table.string('createdBy', 100).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('completedAt').nullable()
    table.datetime('canceledAt').nullable()
    table.string('canceledBy', 100).notNullable().defaultTo('')
    table.string('cancelReason', 500).notNullable().defaultTo('')
    table.string('remark', 500).notNullable().defaultTo('')
    table.integer('version').notNullable().defaultTo(1)

    // 二期预留（本期不启用）
    table.string('accountingPeriod', 7).nullable()
    table.boolean('isBackfill').notNullable().defaultTo(false)
    table.datetime('confirmedAt').nullable()
    table.string('approvalStatus', 32).nullable()
    table.string('approvedBy', 100).nullable()
    table.datetime('approvedAt').nullable()

    table.unique(['batchNo'], { indexName: 'uniq_settlement_batches_batch_no' })
    table.unique(['idempotencyKey'], { indexName: 'uniq_settlement_batches_idempotency' })
    table.index(['managerId', 'status', 'createdAt'], 'idx_settlement_batches_manager_status')
    table.index(['status', 'createdAt'], 'idx_settlement_batches_status_created')
  })
}

async function createItemsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(ITEMS, (table) => {
    table.string('id', 100).primary()
    table.string('batchId', 100).notNullable()
    table.string('orderId', 100).notNullable()
    table.string('commissionId', 100).notNullable().defaultTo('')
    table.string('userId', 100).notNullable().defaultTo('')
    table.string('payeeNameSnapshot', 200).notNullable().defaultTo('')
    table.string('payeePhoneSnapshot', 50).notNullable().defaultTo('')
    table.string('payeeAccountSnapshot', 200).notNullable().defaultTo('')
    table.string('productNameSnapshot', 500).notNullable().defaultTo('')
    table.bigint('grossAmountCents').notNullable().defaultTo(0)
    table.bigint('feeCents').notNullable().defaultTo(0)
    table.bigint('payableAmountCents').notNullable().defaultTo(0)
    table.bigint('paidAmountCents').notNullable().defaultTo(0)
    table.string('status', 32).notNullable().defaultTo('pending')
    table.string('paymentMethod', 32).notNullable().defaultTo('')
    table.string('payoutVoucherNo', 100).notNullable().defaultTo('')
    table.datetime('paidAt').nullable()
    table.string('paidBy', 100).notNullable().defaultTo('')
    table.datetime('confirmedAt').nullable()
    table.string('confirmedBy', 100).notNullable().defaultTo('')
    table.string('failureReason', 500).notNullable().defaultTo('')
    table.string('cancelReason', 500).notNullable().defaultTo('')
    // 1=占用订单；NULL=已释放（唯一索引允许多个 NULL）
    table.integer('active').nullable().defaultTo(1)
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
    table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

    // 二期预留（本期不启用）
    table.string('accountingPeriod', 7).nullable()
    table.bigint('adjustedAmountCents').notNullable().defaultTo(0)
    table.boolean('isBackfill').notNullable().defaultTo(false)

    table.unique(['orderId', 'active'], { indexName: 'uniq_settlement_items_order_active' })
    table.unique(['batchId', 'orderId'], { indexName: 'uniq_settlement_items_batch_order' })
    table.index(['batchId', 'status'], 'idx_settlement_items_batch_status')
    table.index(['userId', 'status'], 'idx_settlement_items_user_status')
  })
}

async function createVouchersTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(VOUCHERS, (table) => {
    table.string('id', 100).primary()
    // batch_funding：经理 → 平台；item_payout：平台 → 推广者
    table.string('scope', 32).notNullable()
    table.string('batchId', 100).notNullable()
    // 空串表示批次级凭证（不用 NULL，保证去重唯一索引生效）
    table.string('itemId', 100).notNullable().defaultTo('')
    // 鉴权下载地址，不暴露真实存储路径
    table.string('fileUrl', 500).notNullable().defaultTo('')
    // 私有目录内的文件名（不含目录），下载时重新拼接目录
    table.string('storageKey', 255).notNullable().defaultTo('')
    table.string('fileHash', 64).notNullable()
    table.string('fileName', 255).notNullable().defaultTo('')
    table.string('mime', 100).notNullable().defaultTo('')
    table.integer('size').notNullable().defaultTo(0)
    table.string('uploadedBy', 100).notNullable().defaultTo('')
    table.datetime('uploadedAt').notNullable().defaultTo(knex.fn.now())
    table.string('reviewStatus', 32).notNullable().defaultTo('pending')
    table.string('reviewedBy', 100).notNullable().defaultTo('')
    table.datetime('reviewedAt').nullable()
    table.string('rejectReason', 500).notNullable().defaultTo('')

    table.unique(['scope', 'batchId', 'itemId', 'fileHash'], {
      indexName: 'uniq_settlement_vouchers_dedupe',
    })
    table.index(['batchId'], 'idx_settlement_vouchers_batch')
    table.index(['itemId'], 'idx_settlement_vouchers_item')
  })
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, BATCHES))) {
    await createBatchesTable(knex)
  }
  if (!(await hasTable(knex, ITEMS))) {
    await createItemsTable(knex)
  }
  if (!(await hasTable(knex, VOUCHERS))) {
    await createVouchersTable(knex)
  }

  // 订单关联列：可空，不影响存量查询与写入
  if (!(await hasColumn(knex, 'orders', 'payoutBatchId'))) {
    await knex.raw('ALTER TABLE `orders` ADD COLUMN `payoutBatchId` VARCHAR(100) NULL')
  }
  if (!(await hasIndex(knex, 'orders', ORDERS_PAYOUT_INDEX))) {
    await knex.schema.alterTable('orders', (table) => {
      table.index(['payoutBatchId'], ORDERS_PAYOUT_INDEX)
    })
  }
}

export async function down(knex: Knex): Promise<void> {
  if (await hasIndex(knex, 'orders', ORDERS_PAYOUT_INDEX)) {
    await knex.schema.alterTable('orders', (table) => {
      table.dropIndex(['payoutBatchId'], ORDERS_PAYOUT_INDEX)
    })
  }
  if (await hasColumn(knex, 'orders', 'payoutBatchId')) {
    await knex.raw('ALTER TABLE `orders` DROP COLUMN `payoutBatchId`')
  }
  for (const table of [VOUCHERS, ITEMS, BATCHES]) {
    if (await hasTable(knex, table)) {
      await knex.schema.dropTable(table)
    }
  }
}
