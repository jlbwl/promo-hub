/* eslint-disable no-console -- 迁移脚本需要输出逐条校验结果 */
import type { Knex } from 'knex'

/**
 * 商品上架审核工单。
 *
 * 业务背景：管理员下架的商品（admin_offline）经理整改后再次提交上架时，
 * 产品仍保持下架态，同时生成一条待审核工单；管理员审核通过后才真正上架。
 *
 * 设计要点：
 * - 只新增表，不改 products 状态枚举，避免影响用户端可见性口径；
 * - 同一商品重复提交时复用未处理的 pending 工单，不重复制造通知；
 * - 工单保留经理/商品标题快照，商品后续改名也不影响历史工单可读性。
 *
 * 幂等：建表前检查 hasTable，重复执行不报错。
 */

const TABLE = 'product_listing_requests'
const TABLE_CHARSET = 'utf8mb4'
const TABLE_COLLATION = 'utf8mb4_unicode_ci'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  return knex.schema.hasTable(table)
}

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, TABLE)) {
    console.log('[migration 20261203120000] product_listing_requests 已存在，跳过建表')
    return
  }

  await knex.schema
    .createTable(TABLE, (table) => {
      table.charset(TABLE_CHARSET)
      table.collate(TABLE_COLLATION)
      table.string('id', 64).primary()
      table.string('productId', 100).notNullable()
      table.string('productTitle', 500).notNullable().defaultTo('')
      table.string('managerId', 100).notNullable()
      table.string('managerName', 200).notNullable().defaultTo('')
      // pending / approved / rejected
      table.string('status', 16).notNullable().defaultTo('pending')
      // 经理提交时的整改说明（当前入口未强制填写，保留扩展位）
      table.string('requestNote', 500).notNullable().defaultTo('')
      // 管理员审核意见；驳回时经理端可见
      table.string('adminRemark', 500).notNullable().defaultTo('')
      table.string('handledBy', 100).notNullable().defaultTo('')
      table.datetime('handledAt').nullable()
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())

      table.index(['status', 'createdAt'], 'idx_plr_status_created')
      table.index(['productId', 'status'], 'idx_plr_product_status')
      table.index(['managerId'], 'idx_plr_manager')
    })
  console.log('[migration 20261203120000] 新建 product_listing_requests')
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(TABLE)
  console.log('[migration 20261203120000] 已回滚 product_listing_requests')
}
