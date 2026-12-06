/* eslint-disable no-console -- 迁移脚本需要输出回填前后的核对条数 */
import type { Knex } from 'knex'

/**
 * 存量「已收单但未交单」回填为「已交单」。
 *
 * 背景：交单上线（20261205210000_orders_submission）只加列、不回填，
 * 上线前通过微信群交单并由管理后台标记「已收单」的历史订单 submitted 仍为 0，
 * 导致用户端/每日收单页同时出现「已收单 + 未交单」的矛盾标签。
 *
 * 口径（与列表/标签展示一致）：
 *   daily_order_receipts 存在该订单的收单记录
 *   AND orders.submitted = 0
 *   AND orders.deleted = 0 AND orders.status <> 'merged'
 *
 * 只改交单状态字段：
 *   submitted = 1，submittedAt 缺失时取收单标记时间（已存在则保留）。
 * 不动金额、佣金、审核/收单状态与任何其它列。
 *
 * 迁移由 knex 在事务内执行（config.transaction=true），失败整体回滚；
 * 幂等：重复执行只影响 submitted 仍为 0 的已收单订单，回填后再次执行为 0 条。
 */

const ORDERS = 'orders'
const RECEIPTS = 'daily_order_receipts'

export const config = { transaction: true }

const ELIGIBLE_CONDITIONS = [
  'o.submitted = 0',
  'o.deleted = 0',
  "o.status <> 'merged'",
  `EXISTS (SELECT 1 FROM ${RECEIPTS} r WHERE r.orderId = o.id)`,
].join(' AND ')

async function countEligible(knex: Knex): Promise<number> {
  const [rows] = await knex.raw(`SELECT COUNT(*) AS cnt FROM ${ORDERS} o WHERE ${ELIGIBLE_CONDITIONS}`)
  const row = (rows as Array<{ cnt?: number | string }>)[0]
  return Number(row?.cnt) || 0
}

export async function up(knex: Knex): Promise<void> {
  const hasSubmitted = await knex.schema.hasColumn(ORDERS, 'submitted')
  const hasSubmittedAt = await knex.schema.hasColumn(ORDERS, 'submittedAt')
  if (!hasSubmitted || !hasSubmittedAt) {
    throw new Error('[migration 20261206120000] 缺少 orders.submitted / submittedAt，请先执行交单字段迁移')
  }

  const before = await countEligible(knex)
  console.log(`[migration 20261206120000] 回填前：已收单未交单 ${before} 单`)

  if (before > 0) {
    await knex.raw(
      `UPDATE ${ORDERS} o
       JOIN ${RECEIPTS} r ON r.orderId = o.id
       SET o.submitted = 1, o.submittedAt = COALESCE(o.submittedAt, r.markedAt)
       WHERE ${ELIGIBLE_CONDITIONS}`
    )
  }

  const after = await countEligible(knex)
  console.log(
    `[migration 20261206120000] 回填后：已收单未交单 ${after} 单（本次更新 ${before - after} 单）`
  )
  if (after !== 0) {
    throw new Error(`[migration 20261206120000] 回填未完成，仍有 ${after} 单已收单未交单`)
  }
}

export async function down(): Promise<void> {
  // 纯状态回填，不提供反向回滚；需要恢复时使用发布前数据库快照
  console.log('[migration 20261206120000] down 不执行任何操作（交单标记回填不可逆）')
}
