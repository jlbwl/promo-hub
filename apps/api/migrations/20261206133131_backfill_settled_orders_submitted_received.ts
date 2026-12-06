/* eslint-disable no-console -- 迁移脚本需要输出回填前后的核对条数 */
import type { Knex } from 'knex'

/**
 * 存量「交单中心上线前已发放，但仍未交单、未收单」订单回填。
 *
 * 背景：交单中心上线（20261205210000_orders_submission）只加列、不回填。
 * 上线前已完成发放（status='settled'）的历史订单，有些是在收单/交单中心
 * 之前通过旧流程处理的，既没有 orders.submitted 标记，也没有
 * daily_order_receipts 收单记录，导致页面同时出现「已发放 + 未交单 + 未收单」
 * 的矛盾标签。
 *
 * 口径（以交单中心上线时间为界）：
 *   o.status = 'settled'              已发放
 *   AND o.deleted = 0
 *   AND o.submitted = 0               未交单
 *   AND o.settledAt IS NOT NULL
 *   AND o.settledAt < 交单中心上线时间  上线前已发放
 *   AND 不存在 daily_order_receipts 记录（未收单）
 *
 * 只改状态相关字段：
 *   orders.submitted = 1，orders.submittedAt 缺失时取 settledAt（已有则保留）；
 *   daily_order_receipts 补一条收单记录，markedAt 取 settledAt。
 * 显式写入 updatedAt = updatedAt，避免 MySQL ON UPDATE 自动刷新其它业务时间。
 * 不动订单 status、金额、佣金、审核/结算数据与任何其它列。
 *
 * 迁移由 knex 在事务内执行（config.transaction=true），失败整体回滚；
 * 幂等：重复执行只影响仍满足条件的订单，回填后再次执行为 0 条。
 * 回滚：down 仅删除本迁移写入的 system_backfill 收单记录并复位交单标记；
 * 生产回滚优先使用执行前的库快照。
 */

const ORDERS = 'orders'
const RECEIPTS = 'daily_order_receipts'
/** 收单标记人：用于区分本迁移补录与真实管理员操作，便于精确回滚 */
const MARKED_BY = 'system_backfill'
const MARKED_BY_NAME = '历史数据回填'
/** 交单字段迁移（交单中心上线）的执行时间，作为「上线前」的判定边界 */
const SUBMISSION_CENTER_LAUNCH_AT = '2026-12-05 23:06:18'

export const config = { transaction: true }

interface EligibleRow {
  id: string
  submittedAt: string | null
  settledAt: string
}

const ELIGIBLE_CONDITIONS = [
  "o.status = 'settled'",
  'o.deleted = 0',
  'o.submitted = 0',
  'o.settledAt IS NOT NULL',
  'o.settledAt < ?',
  `NOT EXISTS (SELECT 1 FROM ${RECEIPTS} r WHERE r.orderId = o.id)`,
].join(' AND ')

async function countEligible(knex: Knex): Promise<number> {
  const [rows] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM ${ORDERS} o WHERE ${ELIGIBLE_CONDITIONS}`,
    [SUBMISSION_CENTER_LAUNCH_AT]
  )
  const row = (rows as Array<{ cnt?: number | string }>)[0]
  return Number(row?.cnt) || 0
}

export async function up(knex: Knex): Promise<void> {
  const hasSubmitted = await knex.schema.hasColumn(ORDERS, 'submitted')
  const hasSubmittedAt = await knex.schema.hasColumn(ORDERS, 'submittedAt')
  if (!hasSubmitted || !hasSubmittedAt) {
    throw new Error(
      '[migration 20261206133131] 缺少 orders.submitted / submittedAt，请先执行交单字段迁移'
    )
  }

  const before = await countEligible(knex)
  console.log(
    `[migration 20261206133131] 回填前：上线前已发放但未交单未收单 ${before} 单`
  )
  if (before === 0) {
    console.log('[migration 20261206133131] 无待回填订单，跳过（幂等空跑）')
    return
  }

  const [rawRows] = await knex.raw(
    `SELECT o.id, o.submittedAt, o.settledAt
     FROM ${ORDERS} o
     WHERE ${ELIGIBLE_CONDITIONS}
     ORDER BY o.id
     FOR UPDATE`,
    [SUBMISSION_CENTER_LAUNCH_AT]
  )
  const rows = rawRows as EligibleRow[]
  if (rows.length !== before) {
    throw new Error(
      `[migration 20261206133131] 锁定订单数 ${rows.length} 与计数 ${before} 不一致`
    )
  }

  const ids = rows.map((row) => row.id)
  const placeholders = ids.map(() => '?').join(', ')

  await knex.raw(
    `UPDATE ${ORDERS}
     SET submitted = 1,
         submittedAt = COALESCE(submittedAt, settledAt),
         updatedAt = updatedAt
     WHERE id IN (${placeholders})
       AND status = 'settled' AND deleted = 0 AND submitted = 0`,
    ids
  )

  await knex.raw(
    `INSERT INTO ${RECEIPTS} (orderId, markedBy, markedByName, markedAt)
     VALUES ${rows.map(() => '(?, ?, ?, ?)').join(', ')}
     ON DUPLICATE KEY UPDATE orderId = VALUES(orderId)`,
    rows.flatMap((row) => [row.id, MARKED_BY, MARKED_BY_NAME, row.settledAt])
  )

  const after = await countEligible(knex)
  if (after !== 0) {
    throw new Error(
      `[migration 20261206133131] 回填未完成，仍有 ${after} 单未交单未收单`
    )
  }

  const [verifiedRows] = await knex.raw(
    `SELECT COUNT(*) AS cnt
     FROM ${ORDERS} o
     JOIN ${RECEIPTS} r ON r.orderId = o.id
     WHERE o.id IN (${placeholders})
       AND o.submitted = 1
       AND o.submittedAt IS NOT NULL
       AND r.markedBy = ?`,
    [...ids, MARKED_BY]
  )
  const verified = Number((verifiedRows as Array<{ cnt?: number | string }>)[0]?.cnt) || 0
  if (verified !== ids.length) {
    throw new Error(
      `[migration 20261206133131] 校验失败：${verified}/${ids.length} 单未达到已交单+已收单`
    )
  }

  console.log(
    `[migration 20261206133131] 回填完成：${ids.length} 单（submittedAt=settledAt，收单标记 ${MARKED_BY}）`
  )
}

export async function down(knex: Knex): Promise<void> {
  const [rawRows] = await knex.raw(
    `SELECT orderId FROM ${RECEIPTS} WHERE markedBy = ?`,
    [MARKED_BY]
  )
  const ids = (rawRows as Array<{ orderId: string }>).map((row) => row.orderId)
  if (ids.length === 0) {
    console.log('[migration 20261206133131] 无本迁移生成的收单记录，跳过回滚')
    return
  }

  const placeholders = ids.map(() => '?').join(', ')
  await knex.raw(`DELETE FROM ${RECEIPTS} WHERE markedBy = ?`, [MARKED_BY])
  await knex.raw(
    `UPDATE ${ORDERS}
     SET submitted = 0, submittedAt = NULL, updatedAt = updatedAt
     WHERE id IN (${placeholders}) AND status = 'settled' AND submitted = 1`,
    ids
  )
  console.log(`[migration 20261206133131] 已回滚 ${ids.length} 单的交单/收单状态`)
}
