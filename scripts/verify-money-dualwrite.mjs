#!/usr/bin/env node
/**
 * 金额双写一致性只读校验。
 *
 *   node scripts/verify-money-dualwrite.mjs            # 报告模式，始终退出 0
 *   node scripts/verify-money-dualwrite.mjs --strict   # 存在不一致时退出 1
 *
 * 规则：仅比对两列都非 NULL 的行；历史行新列为 NULL 时跳过（不回填）。
 * 本脚本只读，不写库。
 */
import { createRequire } from 'node:module'

const apiRequire = createRequire(new URL('../apps/api/package.json', import.meta.url))
const mysql = apiRequire('mysql2/promise')

const STRICT = process.argv.includes('--strict')

/** 每对：[表, 元列, 分列] */
const PAIRS = [
  ['products', 'price', 'priceCents'],
  ['cart', 'productPrice', 'productPriceCents'],
  ['orders', 'productPrice', 'productPriceCents'],
  ['commissions', 'amount', 'amountCents'],
  ['commission_snapshots', 'productPrice', 'productPriceCents'],
  ['commission_snapshots', 'prepayAmount', 'prepayAmountCents'],
  ['commission_snapshots', 'tailAmount', 'tailAmountCents'],
  ['commission_settlements', 'amount', 'amountCents'],
  ['settlement_items', 'grossAmount', 'grossAmountCents'],
  ['settlement_items', 'fee', 'feeCents'],
  ['settlement_items', 'payableAmount', 'payableAmountCents'],
  ['settlement_items', 'paidAmount', 'paidAmountCents'],
  ['settlement_items', 'adjustedAmount', 'adjustedAmountCents'],
  ['settlement_batches', 'totalPayable', 'totalPayableCents'],
  ['settlement_batches', 'fundingAmount', 'fundingAmountCents'],
  ['team_tail_settlements', 'netAmount', 'netAmountCents'],
]

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD ?? '',
  database: process.env.DB_NAME || 'promo_hub',
  supportBigNumbers: true,
  bigNumberStrings: true,
})

const report = []
let totalCompared = 0
let totalMismatch = 0
let missingColumns = 0

try {
  for (const [table, yuanColumn, centsColumn] of PAIRS) {
    let rows
    try {
      ;[rows] = await conn.query(
        `SELECT
           SUM(CASE WHEN \`${centsColumn}\` IS NOT NULL AND \`${yuanColumn}\` IS NOT NULL
                     AND ABS(\`${centsColumn}\` - ROUND(\`${yuanColumn}\` * 100)) > 0 THEN 1 ELSE 0 END) AS mismatch,
           SUM(CASE WHEN \`${centsColumn}\` IS NOT NULL AND \`${yuanColumn}\` IS NOT NULL THEN 1 ELSE 0 END) AS compared
         FROM \`${table}\``
      )
    } catch (error) {
      if (error?.code === 'ER_BAD_FIELD_ERROR') {
        console.warn(`跳过 ${table}.${yuanColumn}/${centsColumn}：列不存在（迁移未执行？）`)
        missingColumns += 1
        continue
      }
      throw error
    }
    const mismatch = Number(rows[0]?.mismatch ?? 0)
    const compared = Number(rows[0]?.compared ?? 0)
    totalMismatch += mismatch
    totalCompared += compared
    report.push({ table, yuanColumn, centsColumn, compared, mismatch })
    console.log(
      `${mismatch === 0 ? '✅' : '❌'} ${table}.${yuanColumn} ↔ ${centsColumn}：比对 ${compared} 行，不一致 ${mismatch} 行`
    )
  }
} finally {
  await conn.end()
}

console.log(
  `\n汇总：${report.length} 组字段，比对 ${totalCompared} 行，不一致 ${totalMismatch} 行` +
    (missingColumns ? `，缺列跳过 ${missingColumns} 组` : '')
)

if (STRICT && totalMismatch > 0) {
  process.exitCode = 1
}
