/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 上架审核工单来源标识。
 *
 * 业务背景：AI 工作台按价格表 + docx 生成的产品一律为 draft，需要进入管理后台
 * 「上架审核」。为了在同一个审核列表里区分「AI 工作台生成的草稿」与「经理手工提交的
 * 审核」，在既有工单表上补一列来源，而不改 products 表结构：
 * - products 状态枚举与读写映射保持不变，用户端可见性口径零影响；
 * - 工单本身已快照商品/经理信息，来源属于审核侧关注点，放工单上语义更聚合。
 *
 * 取值：manager（经理提交，含历史数据默认值）/ ai_workbench（AI 工作台生成草稿）。
 * 幂等：表或列已存在时跳过，重复执行不报错。
 */

const TABLE = 'product_listing_requests'
const COLUMN = 'source'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) {
    console.log(`[migration 20261224120000] ${TABLE} 不存在，跳过`)
    return
  }
  if (await knex.schema.hasColumn(TABLE, COLUMN)) {
    console.log(`[migration 20261224120000] ${TABLE}.${COLUMN} 已存在，跳过`)
    return
  }

  await knex.schema.alterTable(TABLE, (table) => {
    table.string(COLUMN, 32).notNullable().defaultTo('manager').after('status')
  })
  console.log(`[migration 20261224120000] ${TABLE} 新增 ${COLUMN}`)
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasTable(TABLE))) return
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) return

  await knex.schema.alterTable(TABLE, (table) => {
    table.dropColumn(COLUMN)
  })
  console.log(`[migration 20261224120000] ${TABLE} 已回滚 ${COLUMN}`)
}
