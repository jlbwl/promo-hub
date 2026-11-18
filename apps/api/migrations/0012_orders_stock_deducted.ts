import type { Knex } from 'knex'

/**
 * 库存语义拆分 + 下单扣减标记。
 *
 * 1. `orders.stockDeducted`：记录下单时是否真实扣减过库存。
 *    - 1 = 扣减过；0 = 未扣减（不限量/合并单）；NULL = 迁移前的历史订单。
 *    驳回时据此回补，避免继续用「当前库存 > 0」推断导致最后一件不回补。
 * 2. `products.stock`：旧语义中 0 表示「不限量」，新语义 -1/NULL 表示不限量、0 表示售罄。
 *    迁移把历史 0 / NULL 统一为 -1，保持现有商品可售状态不变。
 *
 * 幂等：列存在性查 information_schema；语义更新可重复执行。
 * 本迁移只新增列与更新既有列，不建新表，不涉及跨表字符串关联，无排序规则风险。
 */

const COLUMN = 'stockDeducted'

async function hasColumn(knex: Knex, table: string, column: string): Promise<boolean> {
  const rows = await knex('information_schema.columns')
    .select('COLUMN_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table, COLUMN_NAME: column })
    .limit(1)
  return rows.length > 0
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasColumn(knex, 'orders', COLUMN))) {
    await knex.raw(
      "ALTER TABLE `orders` ADD COLUMN `stockDeducted` TINYINT(1) NULL COMMENT '下单是否扣减库存：1 是 / 0 否 / NULL 历史单'"
    )
  }

  // 旧语义 0 = 不限量，迁移为 -1；NULL 同样视为不限量
  await knex.raw('UPDATE `products` SET `stock` = -1 WHERE `stock` = 0')
  await knex.raw('UPDATE `products` SET `stock` = -1 WHERE `stock` IS NULL')

  console.log('[migration 0012] orders.stockDeducted 已就绪；products.stock 的 0/NULL 已归一为 -1（不限量）')
}

export async function down(knex: Knex): Promise<void> {
  // 回退到旧语义：-1 与 0 都表示不限量，统一写 0
  await knex.raw('UPDATE `products` SET `stock` = 0 WHERE `stock` = -1')

  if (await hasColumn(knex, 'orders', COLUMN)) {
    await knex.raw('ALTER TABLE `orders` DROP COLUMN `stockDeducted`')
  }
}
