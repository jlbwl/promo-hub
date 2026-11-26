import type { Knex } from 'knex'

/**
 * 实名审核补齐收款卡密文与掩码列。
 *
 * 0037 的 DDL 只保留银行卡指纹，审核端无法核对卡号与姓名是否一致；
 * 补两列仍遵循「明文不入库」：bankCardEnc 为 AES-256-GCM 密文，
 * bankCardMasked 仅用于列表展示。
 */

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

async function hasIndex(knex: Knex, table: string, index: string): Promise<boolean> {
  const rows = await knex('information_schema.statistics')
    .select('INDEX_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, INDEX_NAME: index })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('user_verification'))) return

  if (!(await hasColumn(knex, 'user_verification', 'bankCardMasked'))) {
    await knex.schema.alterTable('user_verification', (table) => {
      table.string('bankCardMasked', 32).notNullable().defaultTo('').after('idCardHash')
    })
    console.log('[migration 0042] 新增 user_verification.bankCardMasked')
  }

  if (!(await hasColumn(knex, 'user_verification', 'bankCardEnc'))) {
    await knex.schema.alterTable('user_verification', (table) => {
      table.text('bankCardEnc').nullable().after('bankCardMasked')
    })
    console.log('[migration 0042] 新增 user_verification.bankCardEnc')
  }

  if (!(await hasIndex(knex, 'user_verification', 'idx_user_verification_bank_fp'))) {
    await knex.schema.alterTable('user_verification', (table) => {
      table.index(['bankCardFingerprint'], 'idx_user_verification_bank_fp')
    })
    console.log('[migration 0042] 新增索引 user_verification.idx_user_verification_bank_fp')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('user_verification'))) return

  if (await hasIndex(knex, 'user_verification', 'idx_user_verification_bank_fp')) {
    await knex.schema.alterTable('user_verification', (table) => {
      table.dropIndex(['bankCardFingerprint'], 'idx_user_verification_bank_fp')
    })
    console.log('[migration 0042] 回滚索引 user_verification.idx_user_verification_bank_fp')
  }
  for (const column of ['bankCardEnc', 'bankCardMasked']) {
    if (await hasColumn(knex, 'user_verification', column)) {
      await knex.schema.alterTable('user_verification', (table) => {
        table.dropColumn(column)
      })
      console.log(`[migration 0042] 回滚 user_verification.${column}`)
    }
  }
}