#!/usr/bin/env node
/**
 * 变更行覆盖率（diff coverage）检查。
 *
 * 读取 vitest 生成的 coverage/coverage-final.json，只统计本次变更新增的可执行语句，
 * 低于阈值时以非零状态退出，供 PR 门禁使用。
 *
 * 用法：
 *   node scripts/ci/diff-coverage.mjs [--base origin/main] [--threshold 50]
 *
 * 说明：
 * - 只统计覆盖率 include 范围内的文件（services/utils/data/controllers/shared）；
 *   前端 .vue 等未纳入覆盖率的文件不会参与判定。
 * - 若变更中没有落在覆盖率范围内的可执行行（例如纯文档/样式改动），直接通过。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

function readArg(flag, fallback) {
  const index = process.argv.indexOf(flag)
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1]
  return fallback
}

const base = readArg('--base', process.env.DIFF_BASE || 'origin/main')
const threshold = Number(readArg('--threshold', '50'))
const coveragePath = resolve('coverage/coverage-final.json')

if (!existsSync(coveragePath)) {
  console.error(`[diff-coverage] 未找到覆盖率报告：${coveragePath}`)
  process.exit(1)
}

if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
  console.error(`[diff-coverage] 非法阈值：${threshold}`)
  process.exit(1)
}

/**
 * 解析 `git diff --unified=0` 输出，返回「文件绝对路径 -> 新增行号集合」。
 */
function collectAddedLines(diffText) {
  const added = new Map()
  let currentFile = null
  for (const line of diffText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      currentFile = resolve(line.slice('+++ b/'.length))
      continue
    }
    if (line.startsWith('+++ /dev/null')) {
      currentFile = null
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk || !currentFile) continue
    const start = Number(hunk[1])
    const count = hunk[2] === undefined ? 1 : Number(hunk[2])
    if (!added.has(currentFile)) added.set(currentFile, new Set())
    const lines = added.get(currentFile)
    for (let i = 0; i < count; i += 1) lines.add(start + i)
  }
  return added
}

let diffText = ''
try {
  diffText = execFileSync(
    'git',
    ['diff', '--unified=0', '--no-color', '--diff-filter=ACMR', `${base}...HEAD`, '--', '*.ts', '*.tsx'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
} catch (error) {
  console.error(`[diff-coverage] 无法计算与 ${base} 的差异：${error.message}`)
  process.exit(1)
}

const addedLines = collectAddedLines(diffText)
const coverage = JSON.parse(readFileSync(coveragePath, 'utf8'))

let total = 0
let covered = 0
const perFile = []

for (const [file, data] of Object.entries(coverage)) {
  const absolute = isAbsolute(file) ? resolve(file) : resolve(process.cwd(), file)
  const lines = addedLines.get(absolute)
  if (!lines || lines.size === 0 || !data.statementMap) continue

  let fileTotal = 0
  let fileCovered = 0
  for (const [id, loc] of Object.entries(data.statementMap)) {
    if (!lines.has(loc.start.line)) continue
    fileTotal += 1
    if ((data.s[id] || 0) > 0) fileCovered += 1
  }
  if (fileTotal === 0) continue

  total += fileTotal
  covered += fileCovered
  perFile.push({
    file: relative(process.cwd(), absolute),
    covered: fileCovered,
    total: fileTotal
  })
}

if (total === 0) {
  console.log(`[diff-coverage] 本次变更没有命中覆盖率统计范围的可执行语句，跳过判定（base=${base}）`)
  process.exit(0)
}

const percent = (covered / total) * 100
perFile.sort((a, b) => a.file.localeCompare(b.file))
for (const item of perFile) {
  const pct = ((item.covered / item.total) * 100).toFixed(1)
  console.log(`  ${pct.padStart(5)}%  ${item.covered}/${item.total}  ${item.file}`)
}
console.log(
  `[diff-coverage] 变更行覆盖率 ${percent.toFixed(2)}%（${covered}/${total}），阈值 ${threshold}%（base=${base}）`
)

if (percent + 1e-9 < threshold) {
  console.error(
    `[diff-coverage] 未达标：变更行覆盖率 ${percent.toFixed(2)}% < ${threshold}%。` +
      '请为新增/修改的代码补充单测后重试。'
  )
  process.exit(1)
}
