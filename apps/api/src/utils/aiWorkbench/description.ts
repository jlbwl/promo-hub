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

/**
 * 资料正文里的「禁止发放到悬赏平台」提示语模板。
 *
 * 锚点：禁止/严禁…发放/发布…；结尾：悬赏(平台/任务/类/app…)；
 * 中间限定在同一句内（遇到句末标点即放弃），避免把后文正文一起吞掉。
 */
const PLATFORM_BAN_PATTERN_SOURCE =
  '(?:禁止|严禁|不得|不允许)(?:发放|发布|派发|推广|发往|发到)' +
  '[^。！？!?；;]{0,80}?' +
  '悬赏(?:平台|任务|类|app|应用|软件|网站|网)*'

/** 归一化字符与原文下标的对应关系（用于把匹配区间映射回原文整段删除） */
interface NormalizedText {
  /** 去掉空白、全角转半角、转小写后的文本 */
  text: string
  /** indexMap[i] = text[i] 在原始字符串中的下标 */
  indexMap: number[]
}

/**
 * 归一化：去掉所有空白（含换行/全角空格）、全角 ASCII 转半角、字母转小写。
 * 这三类差异是同一段提示语在真实文档里最常见的变体来源。
 */
function normalizeForMatch(input: string): NormalizedText {
  let text = ''
  const indexMap: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]
    const code = char.charCodeAt(0)
    if (/\s/.test(char) || code === 0x3000) continue
    const mapped = code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : char
    for (const lower of mapped.toLowerCase()) {
      text += lower
      indexMap.push(i)
    }
  }
  return { text, indexMap }
}

/**
 * 清洗「禁止发放到悬赏平台」提示语。
 *
 * 该段属于内部风控话术（禁止发到秒单、趣闲赚等悬赏平台），不应出现在产品详情页。
 * 真实文档里它常带变体：换行/空格、全半角标点、平台名单顺序与数量不同、句末有无标点，
 * 因此不做原文精确匹配，而是归一化后按「禁止发放 … 悬赏平台」区间匹配，
 * 再映射回原文下标整段删除，保证只删这一段、不动前后正文。
 *
 * 删完若只剩标点/空白，返回空串，由调用方按「无内容」跳过（不报错）。
 */
export function stripPlatformBanNotice(input: string): string {
  const raw = String(input ?? '')
  if (!raw) return ''

  const { text, indexMap } = normalizeForMatch(raw)
  const ranges: Array<[number, number]> = []
  for (const match of text.matchAll(new RegExp(PLATFORM_BAN_PATTERN_SOURCE, 'g'))) {
    const start = match.index ?? 0
    const end = start + match[0].length
    // 命中区间最后一个字符 -> 原文下标，+1 得到原文右开边界
    ranges.push([indexMap[start], indexMap[end - 1] + 1])
  }
  if (ranges.length === 0) return raw

  let kept = ''
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start > cursor) kept += raw.slice(cursor, start)
    cursor = Math.max(cursor, end)
  }
  kept += raw.slice(cursor)

  // 删除后可能留下「。。」「。，」这类叠标点：折叠掉，再裁掉段首多余分隔符；
  // 段尾不裁标点，避免动到正文原有的句末标点
  const collapsed = kept
    .replace(/([。.！!？?])[，,、；;：:]+/g, '$1')
    .replace(/[，,、；;：:]{2,}/g, '，')
    .replace(/[。.！!？?]{2,}/g, '。')
    .replace(/^[\s，,、；;：:。.！!？?]+/, '')
    .replace(/\s+$/, '')
  return /[\p{L}\p{N}]/u.test(collapsed) ? collapsed : ''
}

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
    // 悬赏平台黑名单提示语属于内部风控话术，不进详情页
    const normalized = stripPlatformBanNotice(normalizeParagraph(text))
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

  // 要求/结算方式整段都是悬赏平台提示语时，清洗后为空就不写「要求：」空标签
  const requirement = stripPlatformBanNotice(normalizeParagraph(input.requirement ?? ''))
  if (requirement) push(`要求：${requirement}`)
  const settlement = stripPlatformBanNotice(normalizeParagraph(input.settlement ?? ''))
  if (settlement) push(`结算方式：${settlement}`)
  for (const paragraph of input.paragraphs) push(paragraph)

  return blocks.join('\n')
}
