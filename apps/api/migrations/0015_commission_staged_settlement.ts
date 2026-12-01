import type { Knex } from 'knex'

/**
 * 佣金分阶段结算（预付 + 尾款）：新增 5 张表 + 3 处字段扩展。
 *
 * 设计要点：
 * - commission_snapshots：下单即固化佣金计算快照（比例、金额、计算因子），
 *   后续产品规则变更不影响历史订单；
 * - commission_settlements：分期结算流水，金额行只追加、不修改，
 *   所有修正通过 settleStage = reversal 的负数流水表达；
 * - commission_settlement_operations：核销动作流水（标记已打款/取消/冲正/抵扣），
 *   是唯一允许改变结算单状态的地方，同时落操作人、时间、IP，便于审计；
 * - commission_settlement_vouchers：打款凭证，独立于旧 settlement_vouchers，
 *   避免破坏其 (scope, batchId, itemId, fileHash) 唯一键；
 * - order_refunds：退款事实登记。系统此前没有退款域，一期只做人工登记。
 *
 * 幂等：建表前检查 information_schema；加列/建索引前检查是否存在，重复执行不报错。
 * 排序规则：不显式指定，继承库默认值，与 orders.id / products.id 保持一致，
 * 避免 0011 那类跨表 JOIN 排序规则不一致问题。
 */

const SNAPSHOTS = 'commission_snapshots'
const SETTLEMENTS = 'commission_settlements'
const OPERATIONS = 'commission_settlement_operations'
const VOUCHERS = 'commission_settlement_vouchers'
const REFUNDS = 'order_refunds'

const ORDERS_COMPLETED_INDEX = 'idx_orders_completed_at'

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

async function createSnapshotsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(SNAPSHOTS, (table) => {
    table.string('id', 100).primary()
    // 一个订单只允许一条快照，重试时以唯一键兜底
    table.string('orderId', 100).notNullable()
    table.string('productId', 100).notNullable().defaultTo('')
    table.string('productNameSnapshot', 500).notNullable().defaultTo('')
    // 金额统一用分，避免 DECIMAL 与浮点混用
    table.bigint('productPriceCents').notNullable().defaultTo(0)
    // 预付比例快照：NULL = 未配置（不预付），0-100
    table.decimal('prepayRatio', 5, 2).nullable()
    table.bigint('prepayAmountCents').notNullable().defaultTo(0)
    table.bigint('tailAmountCents').notNullable().defaultTo(0)
    // 计算因子：来源、比例、取整规则、schemaVersion，便于历史复算
    table.json('calcFactors').nullable()
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.unique(['orderId'], { indexName: 'uniq_commission_snapshots_order' })
    table.index(['createdAt'], 'idx_commission_snapshots_created')
  })
}

async function createSettlementsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(SETTLEMENTS, (table) => {
    table.string('id', 100).primary()
    table.string('orderId', 100).notNullable()
    table.string('commissionId', 100).notNullable().defaultTo('')
    table.string('snapshotId', 100).notNullable().defaultTo('')
    // prepay / tail / reversal
    table.string('settleStage', 16).notNullable()
    // 正数应收；reversal 为负数
    table.bigint('amountCents').notNullable()
    // 1=正数 -1=冲正
    table.specificType('direction', 'TINYINT').notNullable().defaultTo(1)
    // 被冲正的结算单 ID，reversal 必填
    table.string('reversalOfId', 100).notNullable().defaultTo('')
    // 人工抵扣的目标订单 ID
    table.string('offsetOrderId', 100).notNullable().defaultTo('')
    table.string('payeeNameSnapshot', 200).notNullable().defaultTo('')
    table.string('payeePhoneSnapshot', 50).notNullable().defaultTo('')
    table.string('payeeAccountSnapshot', 200).notNullable().defaultTo('')
    table.string('productNameSnapshot', 500).notNullable().defaultTo('')
    // 服务端生成，不接受前端传入：prepay:{orderId} / tail:{orderId} / reversal:{refundId}
    table.string('idempotencyKey', 120).notNullable()
    table.string('createdBy', 100).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.unique(['idempotencyKey'], { indexName: 'uniq_cs_idempotency' })
    // 同一订单同阶段只能有一条；冲正行按 reversalOfId 区分
    table.unique(['orderId', 'settleStage', 'reversalOfId'], {
      indexName: 'uniq_cs_order_stage_rev',
    })
    table.index(['settleStage', 'createdAt'], 'idx_cs_stage_created')
    table.index(['orderId'], 'idx_cs_order')
  })
}

async function createOperationsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(OPERATIONS, (table) => {
    table.string('id', 100).primary()
    table.string('settlementId', 100).notNullable()
    table.string('orderId', 100).notNullable().defaultTo('')
    // mark_paid / cancel / reverse / offset
    table.string('action', 24).notNullable()
    table.bigint('amountCents').notNullable().defaultTo(0)
    table.string('voucherId', 100).notNullable().defaultTo('')
    table.string('operatorId', 100).notNullable().defaultTo('')
    table.string('operatorName', 200).notNullable().defaultTo('')
    table.string('operatorRole', 20).notNullable().defaultTo('')
    // 审计三要素：人 / 时间 / IP
    table.string('ip', 64).notNullable().defaultTo('')
    table.string('userAgent', 500).notNullable().defaultTo('')
    table.string('remark', 500).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.index(['settlementId', 'createdAt'], 'idx_cso_settlement_created')
    table.index(['action', 'createdAt'], 'idx_cso_action_created')
    table.index(['orderId'], 'idx_cso_order')
  })
}

async function createVouchersTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(VOUCHERS, (table) => {
    table.string('id', 100).primary()
    table.string('settlementId', 100).notNullable()
    table.string('orderId', 100).notNullable().defaultTo('')
    table.string('fileUrl', 500).notNullable().defaultTo('')
    table.string('storageKey', 255).notNullable().defaultTo('')
    table.specificType('fileHash', 'CHAR(64)').notNullable()
    table.string('fileName', 255).notNullable().defaultTo('')
    table.string('mime', 100).notNullable().defaultTo('')
    table.integer('size').notNullable().defaultTo(0)
    table.string('uploadedBy', 100).notNullable().defaultTo('')
    table.datetime('uploadedAt').notNullable().defaultTo(knex.fn.now())

    // 同一结算单重复上传同一文件只留一条
    table.unique(['settlementId', 'fileHash'], { indexName: 'uniq_csvoucher_dedupe' })
    table.index(['orderId'], 'idx_csvoucher_order')
  })
}

async function createRefundsTable(knex: Knex): Promise<void> {
  await knex.schema.createTable(REFUNDS, (table) => {
    table.string('id', 100).primary()
    table.string('orderId', 100).notNullable()
    // 外部退款单号，人工登记时填写，唯一防重复
    table.string('refundNo', 100).notNullable()
    table.bigint('amountCents').notNullable()
    table.datetime('refundedAt').notNullable()
    // 一期只支持 manual
    table.string('source', 32).notNullable().defaultTo('manual')
    table.string('remark', 500).notNullable().defaultTo('')
    table.string('createdBy', 100).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.unique(['refundNo'], { indexName: 'uniq_order_refunds_no' })
    table.index(['orderId'], 'idx_order_refunds_order')
    table.index(['refundedAt'], 'idx_order_refunds_time')
  })
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTable(knex, SNAPSHOTS))) {
    await createSnapshotsTable(knex)
  }
  if (!(await hasTable(knex, SETTLEMENTS))) {
    await createSettlementsTable(knex)
  }
  if (!(await hasTable(knex, OPERATIONS))) {
    await createOperationsTable(knex)
  }
  if (!(await hasTable(knex, VOUCHERS))) {
    await createVouchersTable(knex)
  }
  if (!(await hasTable(knex, REFUNDS))) {
    await createRefundsTable(knex)
  }

  // 产品预付比例：NULL = 未配置 = 不预付，0 = 明确不预付
  if (!(await hasColumn(knex, 'products', 'prepayRatio'))) {
    await knex.raw(
      "ALTER TABLE `products` ADD COLUMN `prepayRatio` DECIMAL(5,2) NULL COMMENT '预付比例 0-100（新产品/显式修改上限 85），NULL=不预付'"
    )
  }

  // 订单完成时间：尾款触发基准，不新增订单状态
  if (!(await hasColumn(knex, 'orders', 'completedAt'))) {
    await knex.raw(
      "ALTER TABLE `orders` ADD COLUMN `completedAt` DATETIME NULL COMMENT '确认已完成/过售后期时间'"
    )
  }
  if (!(await hasIndex(knex, 'orders', ORDERS_COMPLETED_INDEX))) {
    await knex.schema.alterTable('orders', (table) => {
      table.index(['completedAt'], ORDERS_COMPLETED_INDEX)
    })
  }

  // 操作日志补审计字段：IP / UA / 角色
  if (!(await hasColumn(knex, 'operation_logs', 'ip'))) {
    await knex.raw("ALTER TABLE `operation_logs` ADD COLUMN `ip` VARCHAR(64) NOT NULL DEFAULT ''")
  }
  if (!(await hasColumn(knex, 'operation_logs', 'userAgent'))) {
    await knex.raw(
      "ALTER TABLE `operation_logs` ADD COLUMN `userAgent` VARCHAR(500) NOT NULL DEFAULT ''"
    )
  }
  if (!(await hasColumn(knex, 'operation_logs', 'operatorRole'))) {
    await knex.raw(
      "ALTER TABLE `operation_logs` ADD COLUMN `operatorRole` VARCHAR(20) NOT NULL DEFAULT ''"
    )
  }

  console.log(
    '[migration 0015] 佣金分阶段结算表已就绪：commission_snapshots / commission_settlements / commission_settlement_operations / commission_settlement_vouchers / order_refunds'
  )
}

export async function down(knex: Knex): Promise<void> {
  for (const column of ['ip', 'userAgent', 'operatorRole']) {
    if (await hasColumn(knex, 'operation_logs', column)) {
      await knex.raw(`ALTER TABLE \`operation_logs\` DROP COLUMN \`${column}\``)
    }
  }

  if (await hasIndex(knex, 'orders', ORDERS_COMPLETED_INDEX)) {
    await knex.schema.alterTable('orders', (table) => {
      table.dropIndex(['completedAt'], ORDERS_COMPLETED_INDEX)
    })
  }
  if (await hasColumn(knex, 'orders', 'completedAt')) {
    await knex.raw('ALTER TABLE `orders` DROP COLUMN `completedAt`')
  }

  if (await hasColumn(knex, 'products', 'prepayRatio')) {
    await knex.raw('ALTER TABLE `products` DROP COLUMN `prepayRatio`')
  }

  for (const table of [REFUNDS, VOUCHERS, OPERATIONS, SETTLEMENTS, SNAPSHOTS]) {
    if (await hasTable(knex, table)) {
      await knex.schema.dropTable(table)
    }
  }
}
