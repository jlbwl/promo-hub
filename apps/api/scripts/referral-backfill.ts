#!/usr/bin/env tsx
/* eslint-disable no-console -- CLI 补数脚本，console 即其日志方式 */
/**
 * 拉新激励存量回填（阶段 1）。
 *
 * 默认 **dry-run 只读**：只统计缺口，不写库。
 * 显式追加 --apply 才执行，且每步幂等，可重复运行：
 *   1. 为存量用户补发邀请码（随机 8 位，唯一）；
 *   2. 为缺失用户初始化青铜等级；
 *   3. 为缺失用户初始化零余额钱包。
 *
 * 口径与规划 3.4 节一致：覆盖 users 全量（含已禁用账号，
 * 避免账号恢复后无邀请码/等级/钱包），历史关系与佣金快照不回填。
 *
 * 用法：
 *   pnpm --filter @promo/api exec tsx scripts/referral-backfill.ts
 *   pnpm --filter @promo/api exec tsx scripts/referral-backfill.ts --apply
 */
import { randomUUID } from 'node:crypto'
import { getErrorMessage } from '@promo/shared'
import pool, { query, queryOne, withTransaction } from '../src/db.js'
import { generateInviteCode } from '../src/utils/inviteCode.js'

const APPLY = process.argv.includes('--apply')
const BATCH_SIZE = 500
const REQUIRED_TABLES = [
  'invite_code',
  'invite_level',
  'referral_settings',
  'user_level',
  'user_wallet',
]

interface IdRow {
  id: string
}

interface TableNameRow {
  name: string
}

const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '')}`

async function assertSchema(): Promise<void> {
  const rows = (await query(
    `SELECT TABLE_NAME AS name
       FROM information_schema.tables
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN (${REQUIRED_TABLES.map(() => '?').join(', ')})`,
    REQUIRED_TABLES
  )) as TableNameRow[]
  const existing = new Set(rows.map((row) => row.name))
  const missing = REQUIRED_TABLES.filter((name) => !existing.has(name))
  if (missing.length > 0) {
    throw new Error(`缺少表 ${missing.join(', ')}，请先执行 knex migrate:latest`)
  }

  const level = await queryOne<{ levelCode: string }>(
    'SELECT levelCode FROM invite_level WHERE levelCode = ? LIMIT 1',
    ['bronze']
  )
  const settings = await queryOne<{ id: number }>(
    'SELECT id FROM referral_settings WHERE id = 1 LIMIT 1'
  )
  if (!level || !settings) {
    throw new Error('等级或全局参数种子缺失，请重跑迁移 0035')
  }
}

async function countUsers(): Promise<number> {
  const row = await queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM users')
  return Number(row?.count ?? 0)
}

async function countMissing(table: string): Promise<number> {
  const row = await queryOne<{ count: number }>(
    `SELECT COUNT(*) AS count
       FROM users u
       LEFT JOIN ${table} t
              ON t.userId COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
      WHERE t.userId IS NULL`
  )
  return Number(row?.count ?? 0)
}

async function loadExistingCodes(): Promise<Set<string>> {
  const rows = (await query('SELECT code FROM invite_code')) as Array<{ code: string }>
  return new Set(rows.map((row) => row.code))
}

async function fetchMissingUserIds(table: string, afterId: string): Promise<string[]> {
  const rows = (await query(
    `SELECT u.id
       FROM users u
       LEFT JOIN ${table} t
              ON t.userId COLLATE utf8mb4_unicode_ci = u.id COLLATE utf8mb4_unicode_ci
      WHERE t.userId IS NULL
        AND u.id > ?
      ORDER BY u.id ASC
      LIMIT ${BATCH_SIZE}`,
    [afterId]
  )) as IdRow[]
  return rows.map((row) => row.id)
}

async function backfillInviteCodes(): Promise<number> {
  const usedCodes = await loadExistingCodes()
  let inserted = 0

  for (let pass = 0; pass < 3; pass += 1) {
    let afterId = ''
    let insertedThisPass = 0
    for (;;) {
      const ids = await fetchMissingUserIds('invite_code', afterId)
      if (ids.length === 0) break

      const rows = ids.map((userId) => {
        let code = generateInviteCode()
        let guard = 0
        while (usedCodes.has(code) && guard < 10) {
          code = generateInviteCode()
          guard += 1
        }
        usedCodes.add(code)
        return [newId('ic'), userId, code, 'active']
      })

      const [result] = (await withTransaction((conn) =>
        conn.query('INSERT IGNORE INTO invite_code (id, userId, code, status) VALUES ?', [rows])
      )) as unknown as [{ affectedRows: number }]
      insertedThisPass += Number(result.affectedRows ?? 0)
      afterId = ids[ids.length - 1]
      if (ids.length < BATCH_SIZE) break
    }

    inserted += insertedThisPass
    const remaining = await countMissing('invite_code')
    if (remaining === 0 || insertedThisPass === 0) break
  }

  return inserted
}

async function backfillLevels(): Promise<number> {
  let inserted = 0
  let afterId = ''
  for (;;) {
    const ids = await fetchMissingUserIds('user_level', afterId)
    if (ids.length === 0) break

    const rows = ids.map((userId) => [userId, 'bronze', 300, 0])
    const [result] = (await withTransaction((conn) =>
      conn.query(
        'INSERT IGNORE INTO user_level (userId, currentLevelCode, commissionRateBps, prepayBonusPoints) VALUES ?',
        [rows]
      )
    )) as unknown as [{ affectedRows: number }]
    inserted += Number(result.affectedRows ?? 0)
    afterId = ids[ids.length - 1]
    if (ids.length < BATCH_SIZE) break
  }
  return inserted
}

async function backfillWallets(): Promise<number> {
  let inserted = 0
  let afterId = ''
  for (;;) {
    const ids = await fetchMissingUserIds('user_wallet', afterId)
    if (ids.length === 0) break

    const rows = ids.map((userId) => [userId])
    const [result] = (await withTransaction((conn) =>
      conn.query('INSERT IGNORE INTO user_wallet (userId) VALUES ?', [rows])
    )) as unknown as [{ affectedRows: number }]
    inserted += Number(result.affectedRows ?? 0)
    afterId = ids[ids.length - 1]
    if (ids.length < BATCH_SIZE) break
  }
  return inserted
}

async function main(): Promise<void> {
  await assertSchema()

  const totalUsers = await countUsers()
  const missingCodes = await countMissing('invite_code')
  const missingLevels = await countMissing('user_level')
  const missingWallets = await countMissing('user_wallet')

  console.log(`\n拉新激励存量回填（模式：${APPLY ? 'APPLY 写库' : 'DRY-RUN 只读'}）`)
  console.log(`- 存量用户：${totalUsers}`)
  console.log(`- 待补邀请码：${missingCodes}`)
  console.log(`- 待初始化等级：${missingLevels}`)
  console.log(`- 待初始化钱包：${missingWallets}`)

  if (!APPLY) {
    console.log('\n当前为 dry-run，未写入任何数据。确认无误后追加 --apply 执行。')
    return
  }

  const codes = await backfillInviteCodes()
  const levels = await backfillLevels()
  const wallets = await backfillWallets()

  console.log(`\n完成：邀请码 ${codes}，等级 ${levels}，钱包 ${wallets}`)

  const remaining = {
    codes: await countMissing('invite_code'),
    levels: await countMissing('user_level'),
    wallets: await countMissing('user_wallet'),
  }
  console.log(
    `复核缺口：邀请码 ${remaining.codes}，等级 ${remaining.levels}，钱包 ${remaining.wallets}`
  )
  if (remaining.codes + remaining.levels + remaining.wallets > 0) {
    throw new Error('回填后仍有缺口，请检查并发写入或唯一键冲突')
  }
}

main()
  .catch((error) => {
    console.error('拉新激励回填失败：', getErrorMessage(error))
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })