#!/usr/bin/env tsx
/* eslint-disable no-console -- CLI 脚本：console 即用户界面，与既有 scripts 一致 */
/**
 * 存量超期未交单订单清理（交单保质期 3 天，一次性脚本）。
 *
 * 背景：交单功能上线前的历史订单没有 submitted 标记，其中大量 pending 旧单
 * 永远不会被交单。上线后由接口惰性清理（用户拉列表/管理端打开每日收单页时触发），
 * 本脚本用于上线后主动清一次存量，避免等用户逐个触发。
 *
 * 清理口径与线上惰性清理完全一致：
 *   deleted = 0 AND status = 'pending' AND submitted = 0
 *   AND createdAt < 阈值 AND updatedAt < 阈值
 *   AND NOT EXISTS (该订单的每日收单记录)
 * ——已收单单据（历史微信交单）必须排除，否则会被误清。
 *
 * 默认 **dry-run 只读**：只输出将影响的总行数与按用户分布，不写库。
 * 显式追加 --apply 才执行软删（进回收站，幂等，可重复执行）。
 *
 * 用法：
 *   pnpm --filter @promo/api exec tsx scripts/cleanup-stale-unsubmitted.ts
 *   pnpm --filter @promo/api exec tsx scripts/cleanup-stale-unsubmitted.ts --apply
 */
import { getErrorMessage } from '@promo/shared'
import pool, { query } from '../src/db.js'
import { formatMySQLDateTime } from '../src/data/utils.js'
import { softDeleteStaleUnsubmittedOrders } from '../src/data/order.js'

const APPLY = process.argv.includes('--apply')
const STALE_DAYS = 3

interface UserCountRow {
  userId: string
  cnt: number
}

async function main(): Promise<void> {
  const staleBefore = formatMySQLDateTime(new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000))
  if (!staleBefore) {
    console.error('阈值时间计算失败')
    process.exitCode = 1
    return
  }

  const conditions = [
    'o.deleted = 0',
    "o.status = 'pending'",
    'o.submitted = 0',
    'o.createdAt < ?',
    'o.updatedAt < ?',
    'NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)',
  ]
  const values = [staleBefore, staleBefore]

  const totalRows = (await query(
    `SELECT COUNT(*) AS cnt FROM orders o WHERE ${conditions.join(' AND ')}`,
    values
  )) as Array<{ cnt: number }>
  const total = Number(totalRows[0]?.cnt) || 0

  console.log(`\n超期未交单清理（模式：${APPLY ? 'APPLY 写库' : 'DRY-RUN 只读'}）`)
  console.log(`保质期：${STALE_DAYS} 天，阈值：早于 ${staleBefore}`)
  console.log(`命中订单总数：${total}`)

  if (total > 0) {
    const byUser = (await query(
      `SELECT o.userId, COUNT(*) AS cnt FROM orders o WHERE ${conditions.join(' AND ')}
       GROUP BY o.userId ORDER BY cnt DESC LIMIT 20`,
      values
    )) as UserCountRow[]
    console.log(`\n按用户分布（前 ${byUser.length} 名）：`)
    for (const row of byUser) {
      console.log(`  userId=${row.userId} → ${row.cnt} 单`)
    }
  }

  if (!APPLY) {
    console.log('\n当前为 dry-run，未写入任何数据。确认无误后追加 --apply 执行。')
    return
  }

  if (total === 0) {
    console.log('\n无需清理。')
    return
  }

  const affected = await softDeleteStaleUnsubmittedOrders(staleBefore)
  console.log(`\n完成：已软删 ${affected} 单（进入回收站，可随时恢复）。`)
}

main()
  .catch((error) => {
    console.error('清理脚本执行失败：', getErrorMessage(error))
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })
