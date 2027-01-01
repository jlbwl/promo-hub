#!/usr/bin/env node
/**
 * 关键文件覆盖率下限（D2）。
 *
 * 全局阈值只能守住「整体不塌」，资金核心文件掉一半也能被其它高水位文件盖住。
 * 这里对结算拆出来的三个实现文件单独设下限：
 *   settlement/SettlementBatchWriter（写侧）、settlement/SettlementPayout（读侧与打款）、
 *   settlement/TeamTailSettlement（尾款侧）。
 *
 * 度量口径与 vitest 一致：语句覆盖率（coverage-final.json 的 statementMap + s 计数）。
 * 文件不在报告里同样判失败——那说明它掉出了 coverage.include，不是「100% 覆盖」。
 *
 * 用法：
 *   node scripts/ci/key-file-coverage.mjs [--threshold 55]
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const DEFAULT_THRESHOLD = 55

/** 资金核心文件：低于下限即阻断，阈值只允许上调 */
const KEY_FILES = [
  'apps/api/src/services/settlement/SettlementBatchWriter.ts',
  'apps/api/src/services/settlement/SettlementPayout.ts',
  'apps/api/src/services/settlement/TeamTailSettlement.ts',
]

function readThreshold() {
  const index = process.argv.indexOf('--threshold')
  if (index === -1) return DEFAULT_THRESHOLD
  const value = Number(process.argv[index + 1])
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    console.error(`[key-file-coverage] 非法阈值：${process.argv[index + 1]}`)
    process.exit(1)
  }
  return value
}

const threshold = readThreshold()
const coveragePath = resolve('coverage/coverage-final.json')

if (!existsSync(coveragePath)) {
  console.error(`[key-file-coverage] 未找到覆盖率报告：${coveragePath}（先执行 vitest run --coverage）`)
  process.exit(1)
}

const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'))
const bySuffix = new Map(Object.entries(coverage).map(([file, data]) => [file.replaceAll('\\', '/'), data]))

const failures = []
for (const keyFile of KEY_FILES) {
  const entry = [...bySuffix.entries()].find(([file]) => file.endsWith(keyFile))
  if (!entry) {
    failures.push(`${keyFile}：未出现在覆盖率报告中（检查 vitest.config.ts 的 coverage.include）`)
    console.log(`  ${'--'.padStart(5)}%  ${keyFile}：未进入统计`)
    continue
  }
  const [, data] = entry
  const total = Object.keys(data.statementMap || {}).length
  const covered = Object.entries(data.s || {}).filter(([, count]) => count > 0).length
  const percent = total === 0 ? 100 : (covered / total) * 100
  const ok = percent + 1e-9 >= threshold
  console.log(
    `  ${percent.toFixed(1).padStart(5)}%  ${covered}/${total}  ${keyFile}${ok ? '' : `  ← 低于 ${threshold}%`}`
  )
  if (!ok) failures.push(`${keyFile}：语句覆盖率 ${percent.toFixed(1)}% < ${threshold}%`)
}

if (failures.length > 0) {
  console.error(`[key-file-coverage] 未达标（阈值 ${threshold}%）：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

console.log(`[key-file-coverage] 关键文件语句覆盖率均不低于 ${threshold}%`)
