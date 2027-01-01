/**
 * CSV 输出工具：防公式注入 + RFC 4180 引号转义。
 * 导出文件统一使用 UTF-8 BOM，避免 Excel 打开中文乱码。
 */

import type { Writable } from 'node:stream'

/** UTF-8 BOM（Excel 识别编码用） */
export const UTF8_BOM = '\uFEFF'

/** Excel/WPS 会执行以这些字符开头的单元格，前置单引号阻断公式注入 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/

/** 空值占位符（- / --）不是公式，保持原样，避免导出里出现 '-- 这种脏值 */
const PLACEHOLDER = /^-{1,2}$/

export function escapeCsvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  const safe = FORMULA_PREFIX.test(text) && !PLACEHOLDER.test(text) ? `'${text}` : text
  // 始终用双引号包裹，内部双引号按 CSV 规范转义为两个双引号
  return `"${safe.replace(/"/g, '""')}"`
}

export function toCsvLine(cells: unknown[]): string {
  return `${cells.map(escapeCsvCell).join(',')}\r\n`
}

/**
 * 分块写出一段 CSV：写缓冲满时等待 drain 再继续，
 * 避免大导出把整个文件堆在内存里，也避免一次性拼成超大字符串。
 */
export function writeCsvChunk(target: Writable, chunk: string): Promise<void> {
  if (!chunk) return Promise.resolve()
  if (target.write(chunk)) return Promise.resolve()
  return new Promise<void>((resolve) => target.once('drain', () => resolve()))
}
