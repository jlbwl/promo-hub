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

/** 资料里的一个入口（多码资料才写入描述） */
export interface DescriptionLink {
  /** 用途标签：下载幻影分身 / 去开户 / 链接1 */
  label: string
  /** 网址；小程序码没有网址 */
  url: string
  /** qr=标准二维码，miniprogram=微信小程序码（解不出网址） */
  kind: 'qr' | 'miniprogram' | 'unknown'
}

export interface DescriptionInput {
  /** 价格表「要求」列 */
  requirement?: string
  /** 价格表「结算方式」列 */
  settlement?: string
  /** docx 正文段落（按原顺序） */
  paragraphs: string[]
  /** 产品标题，用于剔除与标题重复的段落 */
  title: string
  /** 多码资料的各入口（按文档顺序）；单码资料不传，保证描述与旧版一致 */
  links?: DescriptionLink[]
}

const LINK_INDEX_LABELS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

/** 入口段落：带可点链接与用途说明（小程序码没有网址，只能文字说明） */
function formatLinkParagraph(link: DescriptionLink, index: number): string {
  const prefix = `${LINK_INDEX_LABELS[index] ?? `${index + 1}.`} ${link.label}：`
  const url = String(link.url ?? '').trim()
  if (!url) {
    return `<p>${escapeHtml(prefix)}微信小程序码，请用微信扫码打开（无网址）</p>`
  }
  const safeUrl = escapeHtml(url)
  return `<p>${escapeHtml(prefix)}<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a></p>`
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

  const pushHtml = (html: string, dedupeText: string): void => {
    const key = dedupeKey(dedupeText)
    if (!key || seen.has(key)) return
    if (blocks.join('\n').length + html.length + 1 > DESCRIPTION_MAX_LENGTH) return
    seen.add(key)
    blocks.push(html)
  }

  const push = (text: string): void => {
    const normalized = normalizeParagraph(text)
    if (!normalized) return
    if (dedupeKey(normalized) === titleKey) return
    pushHtml(`<p>${escapeHtml(normalized)}</p>`, normalized)
  }

  // 多码资料：先说明每个码是什么、哪个是开户入口（单码资料 links 为空，输出与旧版一致）
  if (input.links && input.links.length > 0) {
    push('【资料入口】')
    input.links.forEach((link, index) => {
      pushHtml(formatLinkParagraph(link, index), `${link.label}|${link.url}`)
    })
  }

  if (input.requirement) push(`要求：${input.requirement}`)
  if (input.settlement) push(`结算方式：${input.settlement}`)
  for (const paragraph of input.paragraphs) push(paragraph)

  return blocks.join('\n')
}
