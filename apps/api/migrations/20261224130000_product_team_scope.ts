/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 订单资源分配：产品对用户端团队的可见范围。
 *
 * 业务背景：产品上架时默认对全部推广团队可见，也可以只开放给指定团队；
 * 未勾选的团队在用户端列表看不到、详情打不开、也无法下单。
 *
 * 设计要点（最小改动）：
 * - products 只加一列 teamScope：'all'（默认，历史数据等价于全部团队可见）| 'specified'；
 * - 指定团队用关联表 product_team_scopes 表达，避免把团队列表塞进 JSON 列导致无法索引；
 * - 团队标识沿用现有口径：团队 = users.teamName，比较键 teamKey = 归一化后小写
 *   （与 TeamNameService.teamNameKeyOf 完全一致），teamName 存展示名用于后台回显；
 * - 不建外键：products.id / 团队名称在其它表也都没有跨表外键约束，保持一致。
 *
 * 幂等：列/表已存在时跳过，重复执行不报错。
 */

const PRODUCTS = 'products'
const COLUMN = 'teamScope'
const SCOPES = 'product_team_scopes'

export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(PRODUCTS, COLUMN))) {
    await knex.schema.alterTable(PRODUCTS, (table) => {
      table.string(COLUMN, 16).notNullable().defaultTo('all').after('status')
    })
    console.log(`[migration 20261224130000] ${PRODUCTS} 新增 ${COLUMN}（默认 all）`)
  } else {
    console.log(`[migration 20261224130000] ${PRODUCTS}.${COLUMN} 已存在，跳过`)
  }

  if (await knex.schema.hasTable(SCOPES)) {
    console.log(`[migration 20261224130000] ${SCOPES} 已存在，跳过建表`)
    return
  }

  await knex.schema.createTable(SCOPES, (table) => {
    table.charset('utf8mb4')
    table.collate('utf8mb4_unicode_ci')
    table.string('productId', 100).notNullable()
    // 比较键：归一化 + 小写，与 team_name_registry.nameKey 同口径
    table.string('teamKey', 200).notNullable()
    // 展示名：后台回显用，团队改名时同步更新
    table.string('teamName', 200).notNullable().defaultTo('')
    table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())

    table.primary(['productId', 'teamKey'])
    // 反向查询：某团队可见哪些产品
    table.index(['teamKey'], 'idx_pts_team_key')
  })
  console.log(`[migration 20261224130000] 新建 ${SCOPES}`)
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(SCOPES)
  if (await knex.schema.hasColumn(PRODUCTS, COLUMN)) {
    await knex.schema.alterTable(PRODUCTS, (table) => {
      table.dropColumn(COLUMN)
    })
  }
  console.log('[migration 20261224130000] 已回滚订单资源分配结构')
}
