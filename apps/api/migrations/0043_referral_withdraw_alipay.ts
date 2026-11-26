/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 提现收款方式由银行卡改为支付宝账号。
 *
 * 申请时从 customers 的收款信息取支付宝账号与姓名，仍只落掩码快照；
 * 审核打款需要完整账号时走显式查看接口，完整值以 AES-256-GCM 密文留档，
 * 避免用户后续修改收款信息影响已提交申请的可追溯性。
 */

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('withdraw_apply'))) return

  if (
    (await hasColumn(knex, 'withdraw_apply', 'bankNameSnapshot')) &&
    !(await hasColumn(knex, 'withdraw_apply', 'payMethodSnapshot'))
  ) {
    await knex.raw(
      "ALTER TABLE `withdraw_apply` CHANGE COLUMN `bankNameSnapshot` `payMethodSnapshot` VARCHAR(100) NOT NULL DEFAULT ''"
    )
    console.log('[migration 0043] 重命名 withdraw_apply.bankNameSnapshot → payMethodSnapshot')
  }

  if (
    (await hasColumn(knex, 'withdraw_apply', 'cardNoMasked')) &&
    !(await hasColumn(knex, 'withdraw_apply', 'accountNoMasked'))
  ) {
    await knex.raw(
      "ALTER TABLE `withdraw_apply` CHANGE COLUMN `cardNoMasked` `accountNoMasked` VARCHAR(64) NOT NULL DEFAULT ''"
    )
    console.log('[migration 0043] 重命名 withdraw_apply.cardNoMasked → accountNoMasked')
  }

  if (!(await hasColumn(knex, 'withdraw_apply', 'accountNoEnc'))) {
    await knex.schema.alterTable('withdraw_apply', (table) => {
      table.text('accountNoEnc').nullable().after('accountNoMasked')
    })
    console.log('[migration 0043] 新增 withdraw_apply.accountNoEnc')
  }

  if (!(await hasColumn(knex, 'withdraw_apply', 'accountNameEnc'))) {
    await knex.schema.alterTable('withdraw_apply', (table) => {
      table.text('accountNameEnc').nullable().after('accountNameSnapshot')
    })
    console.log('[migration 0043] 新增 withdraw_apply.accountNameEnc')
  }
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable('withdraw_apply'))) return

  for (const column of ['accountNameEnc', 'accountNoEnc']) {
    if (await hasColumn(knex, 'withdraw_apply', column)) {
      await knex.schema.alterTable('withdraw_apply', (table) => {
        table.dropColumn(column)
      })
      console.log(`[migration 0043] 回滚 withdraw_apply.${column}`)
    }
  }

  if (
    (await hasColumn(knex, 'withdraw_apply', 'payMethodSnapshot')) &&
    !(await hasColumn(knex, 'withdraw_apply', 'bankNameSnapshot'))
  ) {
    await knex.raw(
      "ALTER TABLE `withdraw_apply` CHANGE COLUMN `payMethodSnapshot` `bankNameSnapshot` VARCHAR(100) NOT NULL DEFAULT ''"
    )
    console.log('[migration 0043] 回滚 withdraw_apply.payMethodSnapshot → bankNameSnapshot')
  }

  if (
    (await hasColumn(knex, 'withdraw_apply', 'accountNoMasked')) &&
    !(await hasColumn(knex, 'withdraw_apply', 'cardNoMasked'))
  ) {
    await knex.raw(
      "ALTER TABLE `withdraw_apply` CHANGE COLUMN `accountNoMasked` `cardNoMasked` VARCHAR(64) NOT NULL DEFAULT ''"
    )
    console.log('[migration 0043] 回滚 withdraw_apply.accountNoMasked → cardNoMasked')
  }
}