/**
 * 无编号渠道：价格单行 ↔ 资料文件匹配（纯函数，无 IO）
 *
 * 真实样本特征（见 12.26-12.27 排单计划截图与两份资料）：
 * - 价格单没有订单编号，只有「券商 / 户类型 / 卡种 / 单价 / 要求」；
 * - 文件名里也没有编号，只有「日期 + 券商 + 户类型 + 卡种 + 人工注释」，
 *   例如「11.26中泰限三任意卡-手填可搭配三方.docx---签约投顾(19).docx」；
 * - 文件名里的注释（手填/可搭配三方/签约投顾）是价格单「要求」列的子集，会随批次变化。
 *
 * 因此匹配键只能由「券商 + 卡种」这类稳定字段构成：
 * 1) 券商硬门禁：正文/文件名识别不出券商直接不匹配；
 * 2) 卡种硬过滤：文件提到的是别的卡种、又没提本行卡种，直接排除该行；
 * 3) 户类型（限制3户/不限三/基金户/面签）是软信号——价格单里同一列既可能写户数
 *    限制也可能写户类型（中信建投样本：文件名写「基金户」、价格单该列写「不限制3户」，
 *    「基金户」实际出现在要求列），硬绑三字段会把真样本误杀；
 * 4) 要求列的分词命中做加分，兜住「文件名比价格单多写了注释」的情况。
 */
import { normalizeCellText } from './text.js'
import type { SheetRow } from './types.js'

/** 券商后缀（比较时剥掉，让「中泰」与「中泰证券」等价） */
const BROKER_SUFFIX = /(证券|期货|股份|有限公司|有限责任)/g

/** 户类型同义写法：价格单写「限制3户」，文件名常写「限三」 */
const LIMIT_RULES: Array<{ pattern: RegExp; value: string }> = [
  { pattern: /不限(?:制)?\s*[3三]\s*户?/, value: '不限制3户' },
  { pattern: /限(?:制)?\s*[3三]\s*户?/, value: '限制3户' },
  { pattern: /基金户|基金账户|基金/, value: '基金户' },
  { pattern: /面签/, value: '面签' },
  { pattern: /双开/, value: '双开' }
]

/** 卡种：先认「双开任意卡」「任意卡」，其余取「两字 + 卡」 */
export function normalizeCardType(input: string): string {
  const text = normalizeCellText(input)
  if (!text) return ''
  if (/双开任意卡/.test(text)) return '双开任意卡'
  if (/任意卡|任意/.test(text)) return '任意卡'
  const matched = text.match(/([\u4e00-\u9fa5]{2})卡/)
  return matched ? `${matched[1]}卡` : ''
}

/** 券商归一化：去公司后缀与空白，「中泰证券」→「中泰」 */
export function normalizeBrokerName(input: string): string {
  return normalizeCellText(input).replace(BROKER_SUFFIX, '').replace(/[\s\-_—]/g, '')
}

/** 户类型归一化；无法识别返回空串（未知写法不臆造，避免不同行被错误合并） */
export function normalizeLimitType(input: string): string {
  const text = normalizeCellText(input)
  if (!text) return ''
  for (const rule of LIMIT_RULES) {
    if (rule.pattern.test(text)) return rule.value
  }
  return ''
}

/** 无编号渠道标题里统一的产品后缀（与原有渠道「xxx-数据」的叫法保持一致） */
export const POSITIONAL_TITLE_SUFFIX = '-数据'
/** 与其它渠道经理重名时依次替换的标识符（替换掉 -数据 前的连字符） */
export const TITLE_SEPARATORS = ['~', '!', '#'] as const

/**
 * 无编号渠道的产品标题：券商 + 户类型 + 卡种 + -数据，中间不加连字符。
 * 例：中泰 + 限制3户 + 任意卡 → 「中泰限制3户任意卡-数据」
 */
export function positionalTitle(row: Pick<SheetRow, 'broker' | 'limitType' | 'cardType'>): string {
  const parts = [
    normalizeBrokerName(row.broker ?? ''),
    normalizeLimitType(row.limitType ?? ''),
    normalizeCardType(row.cardType ?? '')
  ].filter(Boolean)
  return `${parts.join('')}${POSITIONAL_TITLE_SUFFIX}`
}

/**
 * 全局重名规避（提交前算好，不靠撞 409 重试）。
 *
 * 本渠道经理自己的同名产品由调用方先认领（归为同一产品，改名无意义），
 * 这里只处理「标题被其它渠道经理占用」：按 ~ ! # 依次替换 -数据 前的连字符，
 * 三个都用完仍冲突时再追加序号，仍冲突返回 null 由调用方转人工。
 */
export function allocatePositionalTitle(
  base: string,
  isTaken: (candidate: string) => boolean
): string | null {
  if (!isTaken(base)) return base
  const stem = base.endsWith(POSITIONAL_TITLE_SUFFIX)
    ? base.slice(0, -POSITIONAL_TITLE_SUFFIX.length)
    : base
  for (const separator of TITLE_SEPARATORS) {
    const candidate = `${stem}${separator}数据`
    if (!isTaken(candidate)) return candidate
  }
  for (let index = 2; index <= 9; index += 1) {
    for (const separator of TITLE_SEPARATORS) {
      const candidate = `${stem}${separator}${index}数据`
      if (!isTaken(candidate)) return candidate
    }
  }
  return null
}

/** 无编号渠道的业务键：券商|户类型|卡种（同一产品跨批次稳定） */
export function positionalBusinessKey(
  row: Pick<SheetRow, 'broker' | 'limitType' | 'cardType'>
): string {
  return [
    normalizeBrokerName(row.broker ?? ''),
    normalizeLimitType(row.limitType ?? ''),
    normalizeCardType(row.cardType ?? '')
  ].join('|')
}

export interface MatchDicts {
  brokers: string[]
  limits: string[]
  cards: string[]
}

/** 用本轮价格表推导词典：券商/卡种/户类型都只在「本张表出现过的写法」里认 */
export function buildMatchDicts(rows: SheetRow[]): MatchDicts {
  const unique = (values: string[]): string[] =>
    Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))
  return {
    brokers: unique(rows.map((row) => normalizeBrokerName(row.broker ?? ''))),
    limits: unique(rows.map((row) => normalizeLimitType(row.limitType ?? ''))),
    cards: unique(rows.map((row) => normalizeCardType(row.cardType ?? '')))
  }
}

/** 文本 → 业务键；识别不出券商时返回空串（老渠道产品因此不会被新键命中） */
export function businessKeyOfText(input: string, dicts: MatchDicts): string {
  const text = normalizeCellText(input).replace(/[\s\-_—]/g, '')
  if (!text) return ''
  const broker = dicts.brokers.find((item) => item && text.includes(item)) ?? ''
  if (!broker) return ''
  const card = dicts.cards.find((item) => item && text.includes(item)) ?? ''
  return [broker, normalizeLimitType(text), card].join('|')
}

/** 要求列分词：按标点/空白切块 */
const REQUIREMENT_SPLIT = /[，,、;；。:：\s+]+/
/** 长句用 4 字窗口兜底（「基金户任意卡可搭配三方需要登录」这类整句不会有标点） */
const WINDOW_SIZE = 4
/** 自动匹配所需的最低分与最小领先幅度 */
export const AUTO_MATCH_MIN_SCORE = 6
export const AUTO_MATCH_MIN_MARGIN = 2

export interface RowMatchCandidate {
  rowIndex: number
  score: number
  /** 该候选行的可读名称，用于提示 */
  label: string
}

export interface RowMatch {
  rowIndex: number | null
  ambiguous: boolean
  score: number
  candidates: RowMatchCandidate[]
  reason: string
}

function squeeze(input: string): string {
  return normalizeCellText(input).replace(/[\s\-_—]/g, '')
}

/** 要求列被文件名/正文覆盖的块数（整块命中，或任一 4 字窗口命中），最多计 3 块 */
function requirementHits(text: string, requirement: string): number {
  const chunks = normalizeCellText(requirement)
    .split(REQUIREMENT_SPLIT)
    .map((chunk) => squeeze(chunk))
    .filter((chunk) => chunk.length >= 2)
  let hits = 0
  for (const chunk of chunks) {
    if (hits >= 3) break
    if (text.includes(chunk)) {
      hits += 1
      continue
    }
    if (chunk.length < WINDOW_SIZE) continue
    for (let start = 0; start + WINDOW_SIZE <= chunk.length; start += 1) {
      if (text.includes(chunk.slice(start, start + WINDOW_SIZE))) {
        hits += 1
        break
      }
    }
  }
  return hits
}

/**
 * 文档（文件名主体 + 正文首段）匹配到价格单行。
 * 返回 rowIndex=null 时由调用方转人工，reason 直接展示给经理。
 */
export function matchDocToRow(input: string, rows: SheetRow[]): RowMatch {
  const text = squeeze(input)
  const empty: RowMatch = { rowIndex: null, ambiguous: false, score: 0, candidates: [], reason: '' }
  if (!text) return { ...empty, reason: '文件名为空，无法匹配价格单' }
  if (rows.length === 0) return { ...empty, reason: '价格表未解析出任何数据行' }

  const brokers = rows.map((row) => normalizeBrokerName(row.broker ?? ''))
  const brokerHit = brokers.map((broker) => Boolean(broker) && text.includes(broker))
  if (!brokerHit.some(Boolean)) {
    return { ...empty, reason: '未能从文件名/正文识别出券商，无法匹配价格单' }
  }

  const cards = rows.map((row) => normalizeCardType(row.cardType ?? ''))
  const textLimit = normalizeLimitType(text)
  const candidates: RowMatchCandidate[] = []

  rows.forEach((row, index) => {
    if (!brokerHit[index]) return
    const card = cards[index]
    // 卡种冲突：正文提到的是别的卡种，却没提本行卡种 → 该行必然不是它
    if (card) {
      const conflicted = cards.some(
        (other, otherIndex) =>
          otherIndex !== index && Boolean(other) && other !== card && text.includes(other) && !text.includes(card)
      )
      if (conflicted) return
    }

    let score = 4
    if (card && text.includes(card)) score += 3
    const limit = normalizeLimitType(row.limitType ?? '')
    if (limit && textLimit === limit) score += 2
    score += requirementHits(text, row.requirement ?? '')

    candidates.push({ rowIndex: index, score, label: positionalTitle(row) })
  })

  if (candidates.length === 0) {
    return { ...empty, reason: '价格表中没有与该资料对应的产品行' }
  }

  candidates.sort((left, right) => right.score - left.score)
  const top = candidates[0]
  if (top.score < AUTO_MATCH_MIN_SCORE) {
    return {
      rowIndex: null,
      ambiguous: false,
      score: top.score,
      candidates,
      reason: `匹配度不足（最高 ${top.score} 分，要求 ${AUTO_MATCH_MIN_SCORE} 分）`
    }
  }
  const second = candidates[1]
  if (second && top.score - second.score < AUTO_MATCH_MIN_MARGIN) {
    const labels = candidates
      .filter((item) => item.score === top.score)
      .map((item) => item.label)
      .join(' / ')
    return {
      rowIndex: null,
      ambiguous: true,
      score: top.score,
      candidates,
      reason: `同时匹配多行（${labels}），请人工确认归属`
    }
  }
  return { rowIndex: top.rowIndex, ambiguous: false, score: top.score, candidates, reason: '' }
}
