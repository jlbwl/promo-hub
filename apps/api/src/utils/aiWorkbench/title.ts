/**
 * 文件名 → 标题/选项/编号解析
 *
 * 约定（与业务方确认，见 2026-12-24 截图）：
 * - 产品标题 = 去掉日期前缀与编号后的文件名，保留「数据」段（立返单保留「立返」段，不追加「数据」）：
 *   12.4-财通不限三任意卡-数据-12299 → 财通不限三任意卡-数据；
 *   12.4-财通不限三任意卡-立返-12299 → 财通不限三任意卡-立返；
 * - 产品选项 = 产品名 + 编号：财通不限三任意卡-12299（多份资料即多个选项）；
 * - 编号取「去掉日期前缀后」最后一组 4-6 位数字，位置不限（数据前/数据后均可）；
 * - 产品名称去掉日期前缀、编号与「数据」段（立返段保留，避免两种单型被合并），用于与价格表「订单名称」列比对。
 */
import { normalizeTitleText } from './text.js'
import type { DocxTitleParts } from './types.js'

const EXTENSION = /\.(docx|doc)$/i
/**
 * 文件名中间残留的扩展名：真实样本里有人把「xxx.docx」直接改名成
 * 「xxx.docx---签约投顾(19).docx」，中间那段 .docx 不清理会污染标题与产品名比对。
 */
const INNER_EXTENSION = /\.(docx|doc)(?=$|[-_\s—])/gi
/** 可选四位年份 + 月.日/月-日/月/日，如 12.24、2026.12.24 */
const DATE_PREFIX = /^(?:(\d{4})[.\-/])?(\d{1,2})[.\-/](\d{1,2})(?!\d)/
const ORDER_NO = /(\d{4,6})(?!\d)/g
/**
 * Mac 微信拖拽下载的系统重名后缀：扩展名前的半角「(数字)」，可能带空格、可能多组。
 * 只认紧贴扩展名的那一段，绝不改动扩展名本身。
 */
const DUPLICATE_SUFFIX = /(?:\s*\(\d+\))+(?=\.[^.]+$)/

/**
 * 清洗系统重名后缀：12.24-财通不限三任意卡-数据-12299 (1).docx → …-12299.docx
 * 不带括号的正常文件名原样返回。
 */
export function stripDuplicateSuffix(fileName: string): string {
  return String(fileName ?? '').replace(DUPLICATE_SUFFIX, '')
}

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
  return `${Number(match[2])}.${Number(match[3])}`
}

/** 按连字符/下划线切段（去掉空段） */
function splitSegments(input: string): string[] {
  return input
    .split(/[-_]/)
    .map((segment) => segment.trim())
    .filter(Boolean)
}

/**
 * 去掉编号段：优先去掉与编号完全相同的独立段；
 * 编号与名称粘在同一段时（如「数据12299」），从该段首尾剥离。
 */
function stripOrderNo(segments: string[], orderNo: string): string[] {
  if (!orderNo) return segments
  const filtered = segments.filter((segment) => segment !== orderNo)
  if (filtered.length !== segments.length) return filtered

  const last = filtered[filtered.length - 1]
  if (!last) return filtered
  const stripped = last
    .replace(new RegExp(`${orderNo}$`), '')
    .replace(new RegExp(`^${orderNo}`), '')
    .replace(/[-_\s]+$/, '')
    .trim()
  if (stripped === last) return filtered

  const next = [...filtered]
  if (stripped) next[next.length - 1] = stripped
  else next.pop()
  return next
}

/**
 * 解析 .docx 文件名（可带扩展名）。
 * title 为新建产品标题（去日期/编号，保留「数据」段）；
 * optionLabel 为产品选项（产品名-编号）；productName 为比对用名称。
 */
export function parseDocxTitle(fileName: string): DocxTitleParts {
  // 先归一化并清掉系统重名后缀：微信拖拽的「(1)」会污染产品名，导致「编号已匹配，但名称不一致」
  const normalized = stripDuplicateSuffix(normalizeTitleText(String(fileName ?? '')))
  const baseName = normalizeTitleText(
    normalized.replace(EXTENSION, '').replace(INNER_EXTENSION, '')
  )
  const datePrefix = extractDatePrefix(baseName)

  // 先剥日期前缀再取编号，避免 2026 这类年份被当成编号
  let rest = baseName
  if (datePrefix) {
    const dateMatch = rest.match(DATE_PREFIX)
    if (dateMatch) rest = rest.slice(dateMatch[0].length).replace(/^[-_\s]+/, '')
  }

  const orderNo = extractOrderNo(rest)
  const segments = stripOrderNo(splitSegments(rest), orderNo)
  const title = segments.join('-') || baseName
  const productName = segments.filter((segment) => segment !== '数据').join('-') || title
  const optionLabel = orderNo ? `${productName}-${orderNo}` : productName

  return {
    baseName,
    title,
    orderNo,
    productName,
    datePrefix,
    optionLabel
  }
}

/**
 * 选项/产品名比对键：去掉日期前缀、编号、「数据」段与扩展名，
 * 让同一产品的不同日期版本（12.24-…-12299 与 财通…-数据）命中同一个选项。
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
