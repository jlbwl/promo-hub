/* eslint-disable no-console -- 迁移脚本需要输出逐项校验结果 */
import type { Knex } from 'knex'

/**
 * 产品大厅「我的排单」队列（KTV 点歌式待做队列）。
 *
 * 设计口径：
 * - 一行 = 某用户队列里的一个产品；sortOrder 从 0 起连续递增，前端按它渲染 ①②③；
 * - 唯一索引 (userId, productId, status)：同一产品同时最多一条 pending + 一条 done，
 *   已完成的产品可以再次加入队列（排到队尾），但不会有两条 pending 重复占位；
 * - 联合索引 (userId, status, sortOrder) 覆盖唯一的读路径：取某用户 pending 队列并按序返回；
 * - status 用 varchar 而非 ENUM：与仓库现有风格一致（products.status / manager_notifications.type
 *   都是 varchar），后续新增状态不需要改表结构；
 * - 完成（done）不删行，保留历史；队列排序只维护 pending 行，done 行不参与编号。
 *   同一产品重复完成时只保留最新一条 done 记录（由服务层在事务内先清旧的 done 行）。
 *
 * 只新增表，不改写任何存量数据。幂等：建表前先查 information_schema。
 */

const QUEUE_TABLE = 'order_queue'

async function hasTable(knex: Knex, table: string): Promise<boolean> {
  const rows = await knex('information_schema.tables')
    .select('TABLE_NAME')
    .whereRaw('TABLE_SCHEMA = DATABASE()')
    .where({ TABLE_NAME: table })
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

export async function up(knex: Knex): Promise<void> {
  if (await hasTable(knex, QUEUE_TABLE)) {
    console.log(`[migration 20270102120000] ${QUEUE_TABLE} 已存在，跳过建表`)
  } else {
    await knex.schema.createTable(QUEUE_TABLE, (table) => {
      table.charset('utf8mb4')
      table.collate('utf8mb4_unicode_ci')
      table.string('id', 100).primary()
      table.string('userId', 100).notNullable()
      table.string('productId', 100).notNullable()
      // 队列内序号，0 起连续；完成/移出后由服务层在事务内把后续行整体前移
      table.integer('sortOrder').notNullable().defaultTo(0)
      // pending = 待做 / done = 已完成
      table.string('status', 20).notNullable().defaultTo('pending')
      table.datetime('createdAt').notNullable().defaultTo(knex.fn.now())
      table.datetime('updatedAt').notNullable().defaultTo(knex.fn.now())
    })
    console.log(`[migration 20270102120000] ${QUEUE_TABLE} 已建立`)
  }

  // 唯一索引：同一用户同一产品在「同一状态」下只能有一行
  // （pending 不会重复占位；已完成的产品可以再次加入，排到队尾）
  if (await hasIndex(knex, QUEUE_TABLE, 'uniq_order_queue_user_product_status')) {
    console.log('[migration 20270102120000] uniq_order_queue_user_product_status 已存在，跳过')
  } else {
    await knex.raw(
      'CREATE UNIQUE INDEX `uniq_order_queue_user_product_status` ON `order_queue` (`userId`, `productId`, `status`)'
    )
    console.log('[migration 20270102120000] uniq_order_queue_user_product_status 唯一索引已新增')
  }

  // 读路径索引：GET /api/queue 固定 WHERE userId=? AND status='pending' ORDER BY sortOrder
  if (await hasIndex(knex, QUEUE_TABLE, 'idx_order_queue_user_status_sort')) {
    console.log('[migration 20270102120000] idx_order_queue_user_status_sort 已存在，跳过')
  } else {
    await knex.raw(
      'CREATE INDEX `idx_order_queue_user_status_sort` ON `order_queue` (`userId`, `status`, `sortOrder`)'
    )
    console.log('[migration 20270102120000] idx_order_queue_user_status_sort 索引已新增')
  }

  console.log('[migration 20270102120000] 我的排单队列结构就绪（未回填任何业务数据）')
}

export async function down(_knex: Knex): Promise<void> {
  // 与仓库约定一致：migrate:down 已禁用，回滚不在这里实现（留空）。
}
