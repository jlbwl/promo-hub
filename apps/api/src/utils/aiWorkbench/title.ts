/**
 * 文件名 → 标题/编号解析
 *
 * 约定（与业务方确认）：
 * - 标题保持原始字符串，只做空白/连字符归一化，保留「数据」段；
 * - 编号取文件名中最后一组 4-6 位数字（真实样本：12.24-财通不限三任意卡-数据-12299）；
 * - 产品名称去掉日期前缀、编号与「数据」段，用于与价格表「订单名称」列比对。
 */
import { normalizeTitleText } from './text.js'
import type { DocxTitleParts } from './types.js'

const EXTENSION = /\.(docx|doc)$/i
const DATE_PREFIX = /^(\d{1,2})[.\-/](\d{1,2})(?!\d)/
const ORDER_NO = /(\d{4,6})(?!\d)/g

/** 取最后一组 4-6 位数字作为编号 */
export function extractOrderNo(input: string): string {
  const text = normalizeTitleText(input)
  let last = ''
  for (const match of text.matchAll(ORDER_NO)) {
    last = match[1] ?? ''
  }
  return last
}

/** 文件名日期前缀（12.24 / 2026.12.24 中的 12.24），无则空串 */
export function extractDatePrefix(input: string): string {
  const text = normalizeTitleText(input)
  const match = text.match(DATE_PREFIX)
  if (!match) return ''
  return `${Number(match[1])}.${Number(match[2])}`
}

/**
 * 解析 .docx 文件名（可带扩展名）。
 * baseName 与 title 相同：保留「数据」段；productName 为比对用名称。
 */
export function parseDocxTitle(fileName: string): DocxTitleParts {
  // 先归一化再判扩展名：文件名可能形如「xxx .docx」（空格在点前）
  const normalized = normalizeTitleText(String(fileName ?? ''))
  const baseName = normalizeTitleText(normalized.replace(EXTENSION, ''))
  const orderNo = extractOrderNo(baseName)
  const datePrefix = extractDatePrefix(baseName)

  let rest = baseName
  if (datePrefix) {
    const dateMatch = rest.match(DATE_PREFIX)
    if (dateMatch) rest = rest.slice(dateMatch[0].length).replace(/^[-_\s]+/, '')
  }
  if (orderNo) {
    const escaped = orderNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    rest = rest.replace(new RegExp(`[-_\\s]*${escaped}\\s*$`), '')
  }
  const productName = rest
    .split(/[-_]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '数据')
    .join('-')

  return {
    baseName,
    title: baseName,
    orderNo,
    productName: productName || baseName,
    datePrefix,
  }
}

/**
 * 选项/产品名比对键：去掉日期前缀、编号、「数据」段与扩展名，
 * 让同一产品的不同日期版本（12.24-…-12299 与 12.19-…-12299）命中同一个选项。
 */
export function optionMatchKey(input: string): string {
  const parsed = parseDocxTitle(input)
  return parsed.productName.replace(/[\s\-_]/g, '')
}

/** 标题中是否包含指定编号（作为独立数字段，避免 12299 命中 112299） */
export function titleHasOrderNo(title: string, orderNo: string): boolean {
  if (!orderNo) return false
  const escaped = orderNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^0-9])${escaped}($|[^0-9])`).test(normalizeTitleText(title))
}
