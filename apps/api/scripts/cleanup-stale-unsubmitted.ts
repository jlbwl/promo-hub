#!/usr/bin/env tsx
/* eslint-disable no-console -- CLI 脚本：console 即用户界面，与既有 scripts 一致 */
/**
 * 存量超期未交单订单清理（交单保质期 3 天，一次性脚本）。
 *
 * 背景：交单功能上线前的历史订单没有 submitted 标记，其中大量 pending 旧单
 * 永远不会被交单。上线后由接口惰性清理（用户拉列表/管理端打开每日收单页时触发），
 * 本脚本用于上线后主动清一次存量，避免等用户逐个触发。
 *
 * 清理口径与线上惰性清理（data/order.ts softDeleteStaleUnsubmittedOrders）完全一致：
 *   deleted = 0 AND status = 'pending' AND submitted = 0
 *   AND createdAt < 阈值 AND updatedAt < 阈值
 *   AND NOT EXISTS (该订单的每日收单记录)
 * ——已收单单据（历史微信交单）必须排除，否则会被误清。
 *
 * 自包含设计（仿 knexfile.ts）：只依赖 dotenv + mysql2，不 import src/，
 * 因此本地仓库（apps/api/scripts/）与生产 release（api/scripts/）下均可直接跑 tsx，
 * .env 统一取脚本上级目录（两种布局下都是应用根）。
 *
 * 默认 **dry-run 只读**：只输出将影响的总行数与按用户分布，不写库。
 * 显式追加 --apply 才执行软删（进回收站，幂等，可重复执行）。
 *
 * 用法：
 *   tsx scripts/cleanup-stale-unsubmitted.ts
 *   tsx scripts/cleanup-stale-unsubmitted.ts --apply
 */
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '..', '.env') })

const APPLY = process.argv.includes('--apply')
const STALE_DAYS = 3

// 与 formatMySQLDateTime 同口径：北京墙钟（+08:00），与数据库 NOW() 存储口径一致
function beijingDateTime(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().replace('T', ' ').substring(0, 19)
}

const CONDITIONS = [
  'o.deleted = 0',
  "o.status = 'pending'",
  'o.submitted = 0',
  'o.createdAt < ?',
  'o.updatedAt < ?',
  'NOT EXISTS (SELECT 1 FROM daily_order_receipts r WHERE r.orderId = o.id)',
].join(' AND ')

interface UserCountRow {
  userId: string
  cnt: number
}

async function main(): Promise<void> {
  const staleBefore = beijingDateTime(new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000))
  const values = [staleBefore, staleBefore]

  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'promo_db',
    charset: 'utf8mb4',
    // mysql2 3.26+ 默认禁止非 TLS 连接自动获取服务器 RSA 公钥，显式打开以保持升级前的认证行为
    allowPublicKeyRetrieval: true,
  })

  try {
    const [totalRows] = await pool.query(`SELECT COUNT(*) AS cnt FROM orders o WHERE ${CONDITIONS}`, values)
    const total = Number((totalRows as Array<{ cnt: number }>)[0]?.cnt) || 0

    console.log(`\n超期未交单清理（模式：${APPLY ? 'APPLY 写库' : 'DRY-RUN 只读'}）`)
    console.log(`库：${process.env.DB_NAME || 'promo_db'}@${process.env.DB_HOST || 'localhost'}`)
    console.log(`保质期：${STALE_DAYS} 天，阈值：早于 ${staleBefore}（北京时间）`)
    console.log(`命中订单总数：${total}`)

    if (total > 0) {
      const [byUser] = await pool.query(
        `SELECT o.userId, COUNT(*) AS cnt FROM orders o WHERE ${CONDITIONS}
         GROUP BY o.userId ORDER BY cnt DESC LIMIT 20`,
        values
      )
      console.log(`\n按用户分布（前 ${(byUser as UserCountRow[]).length} 名）：`)
      for (const row of byUser as UserCountRow[]) {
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

    // 与 softDeleteStaleUnsubmittedOrders 相同：软删并清空去重键，释放手机号占位
    const [result] = await pool.query(
      `UPDATE orders o SET o.deleted = 1, o.deletedAt = NOW(), o.dedupeKey = NULL, o.compoundDedupeKey = NULL
       WHERE ${CONDITIONS}`,
      values
    )
    const affected = Number((result as { affectedRows?: number })?.affectedRows) || 0
    console.log(`\n完成：已软删 ${affected} 单（进入回收站，可随时恢复）。`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error('清理脚本执行失败：', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
