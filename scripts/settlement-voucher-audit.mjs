#!/usr/bin/env node
/**
 * 结算凭证体检（只读）
 *
 * 迁移前后都可执行：只做 SELECT，不写库、不改文件。
 * 输出三块：
 * 1) 按批次的 scope 分布（rows / 不同 itemId 数 / 不同 storageKey 数）
 * 2) 同一 storageKey 被多个 itemId 共用的情况（历史「共用同一凭证」）
 * 3) team_tail_settlements.voucherId 指向失配（不存在 / scope 不对 / itemId 不对）
 *
 * 用法：node scripts/settlement-voucher-audit.mjs [--json]
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import mysql from '../apps/api/node_modules/mysql2/promise.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ENV_PATH = join(__dirname, '..', 'apps', 'api', '.env')

function loadEnv(path) {
  const text = readFileSync(path, 'utf8')
  const env = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index <= 0) continue
    env[trimmed.slice(0, index)] = trimmed.slice(index + 1)
  }
  return env
}

const env = loadEnv(ENV_PATH)
const connection = await mysql.createConnection({
  host: env.DB_HOST || '127.0.0.1',
  port: Number(env.DB_PORT || 3306),
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
  charset: 'utf8mb4',
})

const asJson = process.argv.includes('--json')

const [scopeRows] = await connection.query(`
  SELECT batchId,
         scope,
         COUNT(*) AS rows,
         COUNT(DISTINCT itemId) AS itemCount,
         COUNT(DISTINCT storageKey) AS fileCount
    FROM settlement_vouchers
   GROUP BY batchId, scope
   ORDER BY batchId, scope
`)

const [sharedRows] = await connection.query(`
  SELECT storageKey,
         COUNT(*) AS rows,
         COUNT(DISTINCT itemId) AS itemCount,
         GROUP_CONCAT(DISTINCT itemId ORDER BY itemId) AS itemIds,
         GROUP_CONCAT(DISTINCT batchId ORDER BY batchId) AS batchIds,
         GROUP_CONCAT(DISTINCT scope ORDER BY scope) AS scopes
    FROM settlement_vouchers
   GROUP BY storageKey
  HAVING itemCount > 1
   ORDER BY itemCount DESC, storageKey
`)

const [mismatchRows] = await connection.query(`
  SELECT t.id AS settlementId,
         t.settlementNo,
         t.teamNameSnapshot,
         t.status,
         t.voucherId,
         v.id AS voucherRowId,
         v.scope AS voucherScope,
         v.itemId AS voucherItemId,
         v.batchId AS voucherBatchId
    FROM team_tail_settlements t
    LEFT JOIN settlement_vouchers v ON v.id = t.voucherId
   WHERE t.voucherId <> ''
     AND (v.id IS NULL OR v.scope <> 'team_tail_payout' OR v.itemId <> t.id)
   ORDER BY t.settlementNo
`)

const [[counts]] = await connection.query(`
  SELECT
    (SELECT COUNT(*) FROM settlement_vouchers) AS voucherRows,
    (SELECT COUNT(*) FROM settlement_vouchers WHERE scope = 'batch_funding') AS batchFundingRows,
    (SELECT COUNT(*) FROM settlement_vouchers WHERE scope = 'item_payout') AS itemPayoutRows,
    (SELECT COUNT(*) FROM settlement_vouchers WHERE scope = 'team_tail_payout') AS teamTailRows,
    (SELECT COUNT(*) FROM team_tail_settlements WHERE voucherId <> '') AS teamsWithVoucher,
    (SELECT COUNT(*) FROM team_tail_settlements t
       JOIN settlement_vouchers v ON v.id = t.voucherId
      WHERE t.voucherId <> '' AND v.scope = 'team_tail_payout' AND v.itemId = t.id) AS teamsMatched
`)

await connection.end()

if (asJson) {
  console.log(
    JSON.stringify(
      { counts, scopeRows, sharedRows, mismatchRows },
      null,
      2
    )
  )
  process.exit(0)
}

const divider = '-'.repeat(96)
console.log('== 汇总 ==')
console.log(counts)
console.log(divider)
console.log('== 1) 按批次 scope 分布 ==')
console.table(scopeRows)
console.log(divider)
console.log('== 2) 同一文件被多个 itemId 共用（历史共用凭证）==')
if (sharedRows.length === 0) console.log('无')
else console.table(sharedRows)
console.log(divider)
console.log('== 3) 团队当前凭证 voucherId 指向失配 ==')
if (mismatchRows.length === 0) console.log('无')
else console.table(mismatchRows)
