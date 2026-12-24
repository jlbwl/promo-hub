/**
 * 产品描述合成：价格表「要求/结算方式」+ docx 正文段落
 *
 * - docx 正文常含重复段落（真实样本第 1 段重复两次），按去重键只保留一次；
 * - 标题段落（与文件名相同）不写入描述；
 * - 输出纯文本包裹的 HTML（<p>），入库前仍会经过 sanitizeRichText 白名单过滤。
 */
import { dedupeKey, escapeHtml } from './text.js'

/** 与经理端富文本编辑器上限一致 */
export const DESCRIPTION_MAX_LENGTH = 5000

export interface DescriptionInput {
  /** 价格表「要求」列 */
  requirement?: string
  /** 价格表「结算方式」列 */
  settlement?: string
  /** docx 正文段落（按原顺序） */
  paragraphs: string[]
  /** 产品标题，用于剔除与标题重复的段落 */
  title: string
}

function normalizeParagraph(input: string): string {
  return String(input ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 合成产品描述 HTML */
export function composeDescription(input: DescriptionInput): string {
  const blocks: string[] = []
  const seen = new Set<string>()
  const titleKey = dedupeKey(input.title)

  const push = (text: string): void => {
    const normalized = normalizeParagraph(text)
    if (!normalized) return
    const key = dedupeKey(normalized)
    if (!key || seen.has(key)) return
    if (key === titleKey) return
    const html = `<p>${escapeHtml(normalized)}</p>`
    if (blocks.join('\n').length + html.length + 1 > DESCRIPTION_MAX_LENGTH) return
    seen.add(key)
    blocks.push(html)
  }

  if (input.requirement) push(`要求：${input.requirement}`)
  if (input.settlement) push(`结算方式：${input.settlement}`)
  for (const paragraph of input.paragraphs) push(paragraph)

  return blocks.join('\n')
}
