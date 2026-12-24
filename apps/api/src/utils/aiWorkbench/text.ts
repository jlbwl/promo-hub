/**
 * AI 工作台文本工具：空白/连字符归一化、OCR 词拼接、HTML 转义
 */

/** 全角/长连字符统一为半角 '-' */
export function normalizeDashes(input: string): string {
  return input.replace(/[\u2010-\u2015\uFF0D\u2212]/g, '-')
}

/**
 * 文件名/标题归一化：仅压缩空白、统一连字符，不改动其它字符。
 * 用于「保留原始标题字符串」的场景（仅去噪，不重排顺序）。
 */
export function normalizeTitleText(input: string): string {
  return normalizeDashes(input)
    .replace(/[\u00a0\u3000\t\r\n]+/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 单元格文本清洗：去换行、压缩空白 */
export function normalizeCellText(input: string): string {
  return String(input ?? '').replace(/\s+/g, ' ').trim()
}

const CJK = /[\u3000-\u9fff\uf900-\ufaff]/
const ASCII_ALNUM = /[0-9A-Za-z]/

/**
 * 拼接 OCR 词：
 * - 中文之间不加空格（OCR 常把词组切碎，「中」「泰」应拼成「中泰」）；
 * - 两侧都是 ASCII 字母/数字时补一个空格（避免 "2026." "12." 粘成 "2026.12." 之外的情况）；
 * - 标点前后不加空格。
 */
export function smartJoinWords(parts: string[]): string {
  let result = ''
  for (const raw of parts) {
    const part = normalizeCellText(raw)
    if (!part) continue
    if (!result) {
      result = part
      continue
    }
    const prev = result[result.length - 1] ?? ''
    const next = part[0] ?? ''
    const needSpace = ASCII_ALNUM.test(prev) && ASCII_ALNUM.test(next) && !CJK.test(prev) && !CJK.test(next)
    result += needSpace ? ` ${part}` : part
  }
  return result.replace(/\s{2,}/g, ' ').trim()
}

/** HTML 转义（描述由纯文本合成，必须转义后再拼标签） */
export function escapeHtml(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 解析 XML 实体（docx 的 w:t 文本） */
export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 去重用的比较键：忽略空白与全半角标点差异 */
export function dedupeKey(input: string): string {
  return normalizeCellText(input)
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，,。；;：:]+$/g, '')
    .toLowerCase()
}
