/**
 * 佣金审单：粘贴 / CSV / Markdown 表格 → 审单行（纯函数）
 *
 * 低分辨率截图的 OCR 结果不可靠时，最省事的录入口是让操作者直接从 Excel/表格里复制一段文本
 * （制表符分隔）、上传 CSV，或粘贴 Markdown 表格（`| 证券名称 | 姓名 | … |`）。
 * 这里把三种文本统一解析成与截图完全相同的 CommissionAuditRow，后续匹配、预览、确认流程不变。
 *
 * 列定位规则（与截图解析一致，绝不为了对上而放宽姓名/券商校验）：
 * 1) 有表头：按中文列名定位（证券名称/姓名/号码/卡号·营业部/数据反馈/项目名称/日期），
 *    表头行可以是任意行（粘贴时常常带一行标题）；
 * 2) 无表头：按「值的长相」对每一列投票，投票结果作为列映射，并在 warnings 里说明是推断出来的；
 * 3) 单元格为空或与列语义冲突时，再按值的形状在整行里兜底认领（解决列漂移）。
 */
import {
  buildChannelRow,
  channelFieldOf,
  classifyChannelCell,
  type ChannelField,
  type ParsedChannelRow,
} from './channelList.js'

/** 支持的列分隔方式 */
type TableFormat = 'tsv' | 'csv' | 'markdown' | 'space'

export interface ParsedTabularText {
  rows: ParsedChannelRow[]
  skipped: number
  warnings: string[]
  /** 实际使用的列分隔方式（用于在预览里说明） */
  format: TableFormat
  /** 是否按表头列名定位（false 表示按值形状推断） */
  usedHeader: boolean
}

/** 单次导入最大行数（防御性上限，正常清单远小于此） */
export const MAX_IMPORT_ROWS = 2000

/** 去掉 BOM、统一换行、丢弃完全空白的行 */
function toLines(text: string): string[] {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
}

const MARKDOWN_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/

function isMarkdownTable(lines: string[]): boolean {
  if (lines.length < 2) return false
  const withPipe = lines.filter((line) => line.includes('|'))
  if (withPipe.length < 2) return false
  return lines.some((line) => MARKDOWN_SEPARATOR.test(line))
}

/** Markdown 行 → 单元格：去掉首尾竖线，保留空单元格（`| a || c |`） */
function splitMarkdownRow(line: string): string[] {
  let value = line.trim()
  if (value.startsWith('|')) value = value.slice(1)
  if (value.endsWith('|')) value = value.slice(0, -1)
  return value.split('|').map((cell) => cell.trim())
}

/** CSV 行 → 单元格：支持双引号包裹与 `""` 转义 */
function splitCsvRow(line: string, delimiter: string): string[] {
  const cells: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        current += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === delimiter) {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  cells.push(current.trim())
  return cells
}

function detectFormat(lines: string[]): { format: TableFormat; delimiter: string } {
  if (isMarkdownTable(lines)) return { format: 'markdown', delimiter: '|' }
  const sample = lines.slice(0, 20)
  const tabs = sample.reduce((sum, line) => sum + (line.match(/\t/g)?.length ?? 0), 0)
  if (tabs > 0) return { format: 'tsv', delimiter: '\t' }
  const commas = sample.reduce((sum, line) => sum + (line.match(/,/g)?.length ?? 0), 0)
  const semicolons = sample.reduce((sum, line) => sum + (line.match(/;/g)?.length ?? 0), 0)
  if (commas >= sample.length) return { format: 'csv', delimiter: ',' }
  if (semicolons >= sample.length) return { format: 'csv', delimiter: ';' }
  return { format: 'space', delimiter: '' }
}

function splitLine(line: string, format: TableFormat, delimiter: string): string[] {
  if (format === 'markdown') return splitMarkdownRow(line)
  if (format === 'space') return line.split(/\s{2,}|\t/).map((cell) => cell.trim()).filter(Boolean)
  return splitCsvRow(line, delimiter)
}

/** 表头行 → 列映射（出现 ≥2 个已知列名才认，避免把数据行误当表头） */
function headerColumns(cells: string[]): Map<ChannelField, number> | null {
  const columns = new Map<ChannelField, number>()
  cells.forEach((cell, index) => {
    const field = channelFieldOf(cell)
    if (field && !columns.has(field)) columns.set(field, index)
  })
  return columns.size >= 2 ? columns : null
}

/**
 * 无表头时按值形状推断列：每列统计非空值里各字段的票数，取票数最多的字段；
 * 一个字段只分配给票数最高的那一列。
 */
function inferColumns(rows: string[][]): { columns: Map<ChannelField, number>; ambiguous: boolean } {
  const votes = new Map<number, Map<ChannelField, number>>()
  for (const row of rows.slice(0, 200)) {
    row.forEach((cell, index) => {
      const field = classifyChannelCell(cell)
      if (!field) return
      const counter = votes.get(index) ?? new Map<ChannelField, number>()
      counter.set(field, (counter.get(field) ?? 0) + 1)
      votes.set(index, counter)
    })
  }
  const best = new Map<ChannelField, { index: number; count: number }>()
  for (const [index, counter] of votes) {
    for (const [field, count] of counter) {
      const current = best.get(field)
      if (!current || count > current.count) best.set(field, { index, count })
    }
  }
  const columns = new Map<ChannelField, number>()
  for (const [field, item] of best) columns.set(field, item.index)
  const ambiguous = !(columns.has('customerName') || columns.has('phone'))
  return { columns, ambiguous }
}

/** 单个数据行 → 字段值：先按列号取，值语义冲突时再按形状兜底认领 */
function readFields(
  cells: string[],
  columns: Map<ChannelField, number>
): Map<ChannelField, string> {
  const picked = new Map<ChannelField, string>()
  const used = new Set<number>()
  for (const [field, index] of columns) {
    const value = (cells[index] ?? '').trim()
    if (!value) continue
    if (channelFieldOf(value)) continue
    const kind = classifyChannelCell(value)
    if (kind !== null && kind !== field) continue
    picked.set(field, value)
    used.add(index)
  }
  cells.forEach((cell, index) => {
    if (used.has(index)) return
    const value = String(cell ?? '').trim()
    if (!value) return
    const field = classifyChannelCell(value)
    if (!field || picked.has(field)) return
    picked.set(field, value)
  })
  return picked
}

/**
 * 粘贴/导入文本 → 审单行。
 *
 * @param text 原始文本（TSV / CSV / Markdown 表格 / 空格分列）
 * @param source 数据来源标记（paste / csv），写到每一行上供预览展示
 */
export function parseTabularText(text: string, source: 'paste' | 'csv'): ParsedTabularText {
  const warnings: string[] = []
  const lines = toLines(text)
  if (lines.length === 0) {
    return { rows: [], skipped: 0, warnings: ['没有可解析的内容，请粘贴表格或用 CSV 导入'], format: 'tsv', usedHeader: false }
  }
  const { format, delimiter } = detectFormat(lines)
  const table = lines
    // Markdown 的分隔行（|---|:--:|）不是数据
    .filter((line) => !(format === 'markdown' && MARKDOWN_SEPARATOR.test(line)))
    .map((line) => splitLine(line, format, delimiter))
    .filter((cells) => cells.some((cell) => cell.trim() !== ''))

  if (table.length === 0) {
    return { rows: [], skipped: 0, warnings: ['没有可解析的内容，请粘贴表格或用 CSV 导入'], format, usedHeader: false }
  }
  if (table.length > MAX_IMPORT_ROWS + 1) {
    warnings.push(`一次最多导入 ${MAX_IMPORT_ROWS} 行，超出部分已忽略`)
  }

  let startRow = 0
  let columns = headerColumns(table[0])
  if (columns) {
    startRow = 1
  } else {
    // 表头可能被 OCR/复制弄丢：在前 3 行里再找一次
    for (let index = 1; index < Math.min(3, table.length); index += 1) {
      const found = headerColumns(table[index])
      if (found) {
        columns = found
        startRow = index + 1
        warnings.push(`第 ${index + 1} 行看起来是表头，已按该行列名解析`)
        break
      }
    }
  }

  const usedHeader = Boolean(columns)
  if (!columns) {
    const inferred = inferColumns(table)
    if (inferred.ambiguous) {
      return {
        rows: [],
        skipped: 0,
        warnings: [
          '没有识别到表头，也无法按值的形状判断「姓名/号码」列；请保留表头（证券名称、姓名、号码等列名）后重试',
        ],
        format,
        usedHeader: false,
      }
    }
    columns = inferred.columns
    warnings.push('没有识别到表头，已按值的长短/形状推断列（姓名/号码/券商），请核对预览再审核')
  }

  if (!columns.has('customerName')) warnings.push('没有找到「姓名」列，所有行都会因为缺客户名称而无法匹配')
  if (!columns.has('phone') && !columns.has('brokerName')) {
    warnings.push('没有找到「号码」和「证券名称」列，无法判断归属，请检查表头')
  }

  const rows: ParsedChannelRow[] = []
  let skipped = 0
  const dataRows = table.slice(startRow, startRow + MAX_IMPORT_ROWS)
  dataRows.forEach((cells, index) => {
    // 重复表头行（Excel 分页复制会带多份表头）
    if (headerColumns(cells)) return
    const parsed = buildChannelRow(readFields(cells, columns as Map<ChannelField, number>), {
      imageIndex: 0,
      rowIndex: rows.length,
      rowKey: `import-${index}`,
      source,
    })
    if (!parsed) {
      skipped += 1
      return
    }
    rows.push(parsed)
  })

  if (skipped > 0) {
    warnings.push(`有 ${skipped} 行没有识别出姓名/号码/券商，已跳过`)
  }
  return { rows, skipped, warnings, format, usedHeader }
}
