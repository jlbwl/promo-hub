/**
 * 价格表 OCR 解析（纯函数，无 IO）
 *
 * 真实样本（1609x662 截图）特征：
 * - 表头单行：订单名称 / 单价 / 要求 / 结算方式，无竖线网格；
 * - 数据行以左侧序号列对齐，间距约 36px；要求列存在换行（同一行拆成两个 y 带）；
 * - 底部备注依次为：价格变动项 / 停单项 / 换资料 / 新增 / 备注。
 *
 * 解析策略：
 * 1) 按 y 聚类成「文本带」，含表头关键字的带即表头，用表头词的 x 位置推导列边界；
 * 2) 单价列能解析出数字的带作为行锚点，按中位行距把每个词分配给最近的行锚点
 *    （天然吸收要求列的换行）；未归属任何行的词下落到备注区；
 * 3) 未识别到表头时退化为整行文本解析（能取到编号与单价，要求/结算留空）。
 */
import { extractDatePrefix, extractOrderNo, parseDocxTitle } from './title.js'
import { normalizeCellText, smartJoinWords } from './text.js'
import {
  extractQualifier,
  normalizeCardType,
  normalizeLimitType,
  positionalBusinessKey,
  positionalTitle,
  qualifierParts,
  splitBrokerPrefix
} from './match.js'
import type {
  OcrWord,
  SheetFormat,
  SheetNote,
  SheetNoteType,
  SheetOcrPayload,
  SheetParseResult,
  SheetRow,
  SheetSection
} from './types.js'

type ColumnKey = 'name' | 'price' | 'requirement' | 'settlement'

interface ColumnRange {
  key: ColumnKey
  left: number
  right: number
}

interface Band {
  words: OcrWord[]
  center: number
  top: number
  bottom: number
}

/** 表头关键字 → 列（顺序即匹配优先级） */
const HEADER_TOKENS: Array<{ key: ColumnKey; pattern: RegExp }> = [
  { key: 'name', pattern: /订单|名称|名|称/ },
  { key: 'price', pattern: /单价|价格|价/ },
  { key: 'requirement', pattern: /要求|要|求/ },
  { key: 'settlement', pattern: /结算|方式|结/ }
]

/**
 * 第三种版式（康华项目表）专用表头词：项目名称 / 单价 / 交单格式 / 备注。
 * 只在标准表头**没有**要求列与结算列时才启用，保证前两种版式的列语义一字不变。
 * 语义对应：交单格式 = 要求（按文件交单 / 下号短信），备注列实际写的是结算方式（立返 / 出数据结算）。
 */
const TAGGED_HEADER_TOKENS: Array<{ key: ColumnKey; pattern: RegExp }> = [
  { key: 'requirement', pattern: /交单格式|交单/ },
  { key: 'settlement', pattern: /备注|说明/ }
]

/** 分组横幅关键词：整带无单价且短文本，视为区块标记（立返证券 / 数据证券 / 限三数据 / 建行数据） */
const SECTION_PATTERN = /立返|数据|限三|不限三|建行|排单/
/** 横幅文本长度上限：超过这条线的多是整表注释而不是区块标题 */
const SECTION_MAX_CHARS = 12
/** 重复表头特征词：同一张表出现多次表头时不能当备注 */
const HEADER_NAME_WORDS = /项目名称|订单名称|单价/
const HEADER_TAIL_WORDS = /备注|交单格式|要求|结算方式/

/** 单元格文本的 OCR 置信度下限：低于此值视为不可靠，禁止写库 */
const MIN_CELL_CONFIDENCE = 50
/** 名称里非中文/字母数字的字符比例上限（超过即判定为 OCR 乱码） */
const MAX_GARBLED_RATIO = 0.34

/** 备注关键字 → 备注类型（取行内最靠前的关键字分类） */
const NOTE_KEYWORDS: Array<{ type: SheetNoteType; keys: string[] }> = [
  { type: 'price_change', keys: ['价格变动', '价格调整', '调价'] },
  { type: 'offline', keys: ['停单'] },
  { type: 'file_replace', keys: ['换资料', '换文件', '换码'] },
  { type: 'new', keys: ['新增'] },
  { type: 'remark', keys: ['备注', '说明'] }
]

const PRICE_PATTERN = /^\d{1,5}(?:\.\d{1,2})?$/

/**
 * 单价单元格取数：单元格可能带箭头或货币符号（「15 ↑」「￥18」），
 * 也可能整格返回（阿里云表格模式），因此先剥符号再取前导数字。
 */
export function parsePriceText(input: string): number | null {
  const text = normalizeCellText(input).replace(/[↑↓⬆⬇▲▼元¥￥\s]/g, '')
  const matched = text.match(/^(\d{1,5}(?:\.\d{1,2})?)(?!\d)/)
  if (!matched) return null
  const value = Number(matched[1])
  if (!Number.isFinite(value) || value < 0 || value > 10000) return null
  return value
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function wordCenterY(word: OcrWord): number {
  return (word.y0 + word.y1) / 2
}

function wordCenterX(word: OcrWord): number {
  return (word.x0 + word.x1) / 2
}

/** 按 y 聚类成文本带（同一行/同一备注行的词归为一组） */
export function groupBands(words: OcrWord[], threshold: number): Band[] {
  const sorted = [...words].sort((a, b) => wordCenterY(a) - wordCenterY(b))
  const bands: Band[] = []
  for (const word of sorted) {
    const center = wordCenterY(word)
    const last = bands[bands.length - 1]
    if (last && center - last.bottom <= threshold && center >= last.top - threshold) {
      last.words.push(word)
      last.top = Math.min(last.top, center)
      last.bottom = Math.max(last.bottom, center)
      last.center = (last.top + last.bottom) / 2
      continue
    }
    bands.push({ words: [word], center, top: center, bottom: center })
  }
  return bands
}

const COLUMN_ORDER: ColumnKey[] = ['name', 'price', 'requirement', 'settlement']

interface ColumnAnchor {
  left: number
  right: number
}

/** 表头带 + 各列表头锚点（anchors 只用标准表头词；tagged 另存，避免改动老版式列语义） */
function detectHeader(bands: Band[]): {
  index: number
  anchors: Map<ColumnKey, ColumnAnchor>
  tagged: Map<ColumnKey, ColumnAnchor>
} | null {
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index]
    const anchors = new Map<ColumnKey, ColumnAnchor>()
    const tagged = new Map<ColumnKey, ColumnAnchor>()
    for (const word of band.words) {
      const text = normalizeCellText(word.text)
      if (!text) continue
      const token = HEADER_TOKENS.find((item) => item.pattern.test(text))
      if (token) {
        const existing = anchors.get(token.key)
        if (existing) {
          existing.left = Math.min(existing.left, word.x0)
          existing.right = Math.max(existing.right, word.x1)
        } else {
          anchors.set(token.key, { left: word.x0, right: word.x1 })
        }
        continue
      }
      const taggedToken = TAGGED_HEADER_TOKENS.find((item) => item.pattern.test(text))
      if (!taggedToken) continue
      const existing = tagged.get(taggedToken.key)
      if (existing) {
        existing.left = Math.min(existing.left, word.x0)
        existing.right = Math.max(existing.right, word.x1)
      } else {
        tagged.set(taggedToken.key, { left: word.x0, right: word.x1 })
      }
    }
    if (!anchors.has('name') || !anchors.has('price')) continue
    if (anchors.size < 2) continue
    return { index, anchors, tagged }
  }
  return null
}

/** 数据词在 x 轴上「完全空白」的区间（列之间的真实缝隙） */
function xGaps(words: OcrWord[]): Array<{ start: number; end: number }> {
  const intervals = words
    .map((word) => ({ left: word.x0, right: word.x1 }))
    .filter((item) => Number.isFinite(item.left) && Number.isFinite(item.right))
    .sort((a, b) => a.left - b.left)
  if (intervals.length === 0) return []
  const gaps: Array<{ start: number; end: number }> = []
  let cursor = intervals[0].right
  for (const interval of intervals.slice(1)) {
    if (interval.left - cursor > 1) gaps.push({ start: cursor, end: interval.left })
    cursor = Math.max(cursor, interval.right)
  }
  return gaps
}

/**
 * 列边界：在相邻两列表头之间的空白带里取「最宽的缝」的中点。
 *
 * 真实样本「要求」列表头仅 66px 宽、内容却延伸到 1277px，纯按表头中点会把
 * 「联系地址」的尾部错切进结算方式列；按实际空白缝定位可以稳定命中列间隔。
 * 找不到空白缝（列间粘连）时退回表头中点。
 */
function computeRanges(anchors: Map<ColumnKey, ColumnAnchor>, dataWords: OcrWord[]): ColumnRange[] {
  const columns = COLUMN_ORDER.filter((key) => anchors.has(key))
  const gaps = xGaps(dataWords)
  const ranges: ColumnRange[] = []
  for (let i = 0; i < columns.length; i += 1) {
    const key = columns[i]
    const anchor = anchors.get(key) as ColumnAnchor
    let left: number
    if (i === 0) {
      // 首列左侧留到「订单名称」表头一半宽度，滤掉行序号列
      left = Math.max(0, anchor.left * 0.5)
    } else {
      const prev = anchors.get(columns[i - 1]) as ColumnAnchor
      const upper = anchor.left + (anchor.right - anchor.left) * 0.6
      const candidates = gaps.filter((gap) => {
        const mid = (gap.start + gap.end) / 2
        return mid > prev.right && mid < upper
      })
      const widest = candidates.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0]
      left = widest ? (widest.start + widest.end) / 2 : (prev.right + anchor.left) / 2
    }
    ranges.push({ key, left, right: Number.POSITIVE_INFINITY })
    if (ranges.length > 1) {
      ranges[ranges.length - 2].right = left
    }
  }
  return ranges
}

function columnOf(word: OcrWord, ranges: ColumnRange[]): ColumnKey | null {
  const center = wordCenterX(word)
  for (const range of ranges) {
    if (center >= range.left && center < range.right) return range.key
  }
  return null
}

/** 单元格文本：先按 y 分小行，再按 x 排序拼接，吸收换行 */
function joinCell(words: OcrWord[], lineHeight: number): string {
  if (words.length === 0) return ''
  const bands = groupBands(words, Math.max(4, lineHeight * 0.6))
  return bands
    .map((band) =>
      smartJoinWords(
        [...band.words].sort((a, b) => a.x0 - b.x0).map((word) => word.text)
      )
    )
    .join('')
}

function parseCellPrice(words: OcrWord[]): number | null {
  const candidates = [...words]
    .sort((left, right) => left.x0 - right.x0)
    .map((word) => ({ value: parsePriceText(word.text), width: word.x1 - word.x0 }))
    .filter((item): item is { value: number; width: number } => item.value !== null && item.width >= 4)
  if (candidates.length === 0) return null
  // 价格不会是 1 位数：单价列的「↑」经常被 OCR 成独立的「1」，优先取至少两位的候选
  const preferred = candidates.find((item) => String(item.value).replace('.', '').length >= 2)
  return (preferred ?? candidates[0]).value
}

/** 订单名称列：12.24-财通不限三任意卡-12299 → 编号 + 产品名 */
function splitOrderCell(rawName: string): { orderNo: string; productName: string } {
  const orderNo = extractOrderNo(rawName)
  const parsed = parseDocxTitle(rawName)
  return { orderNo, productName: parsed.productName || rawName }
}

/**
 * 备注分类：按行内最靠前的关键字判定类型，返回类型与关键字之后的内容。
 * 未命中任何关键字返回 null。
 */
export function classifyNoteText(text: string): { type: SheetNoteType; content: string } | null {
  const normalized = normalizeCellText(text)
  if (!normalized) return null
  let best: { type: SheetNoteType; index: number; length: number } | null = null
  for (const item of NOTE_KEYWORDS) {
    for (const key of item.keys) {
      const index = normalized.indexOf(key)
      if (index < 0) continue
      if (!best || index < best.index || (index === best.index && key.length > best.length)) {
        best = { type: item.type, index, length: key.length }
      }
    }
  }
  if (!best) return null
  const content = normalized
    .slice(best.index + best.length)
    // 「停单项：X」「价格变动项：」这类备注把「项」算在关键字后面，需一并剥掉
    .replace(/^项(?:目)?/, '')
    .replace(/^[\s:：,，、;；]+/, '')
    .trim()
  return { type: best.type, content }
}

/** 备注内容里的产品名候选（逗号/顿号分隔，过滤纯数字与过短项） */
export function splitNoteNames(content: string): string[] {
  return content
    .split(/[，,、;；。\s]+/)
    .map((item) => item.replace(/[.。]+$/, '').trim())
    .filter((item) => item.length >= 2 && !/^\d+$/.test(item))
}

/** 名称比对键：去空白与常见后缀差异 */
function nameKey(input: string): string {
  return normalizeCellText(input).replace(/[\s\-_]/g, '')
}

/** 备注中的产品名 → 表格行编号 */
export function attributeNoteNames(names: string[], rows: SheetRow[]): string[] {
  const orderNos: string[] = []
  for (const name of names) {
    const key = nameKey(name)
    if (!key) continue
    for (const row of rows) {
      const rowKey = nameKey(row.productName)
      if (!rowKey) continue
      const matched = rowKey === key || rowKey.includes(key) || key.includes(rowKey)
      if (matched && row.orderNo && !orderNos.includes(row.orderNo)) {
        orderNos.push(row.orderNo)
      }
    }
  }
  return orderNos
}

function buildNote(text: string, rows: SheetRow[]): SheetNote | null {
  const classified = classifyNoteText(text)
  if (!classified) return null
  const names = classified.type === 'remark' ? [] : splitNoteNames(classified.content)
  const orderNos = attributeNoteNames(names, rows)
  // 只有「价格变动」这类全表性备注在未列名时视为作用于全部行；
  // 停单/换资料/新增未列名时保持不作用，避免误下架或误改全部产品。
  const appliesToAll = classified.type === 'price_change' && names.length === 0
  return { type: classified.type, text: normalizeCellText(text), names, orderNos, appliesToAll }
}

function makeRow(rawName: string, price: number | null, requirement: string, settlement: string, y: number): SheetRow {
  const { orderNo, productName } = splitOrderCell(rawName)
  return { orderNo, productName, rawName, price, requirement, settlement, y }
}

/** 无表头时的兜底解析：整行文本里找编号与单价 */
function parseFallbackRows(bands: Band[]): SheetRow[] {
  const rows: SheetRow[] = []
  for (const band of bands) {
    const sorted = [...band.words].sort((a, b) => a.x0 - b.x0)
    const texts = sorted.map((word) => normalizeCellText(word.text))
    let orderIndex = -1
    for (let i = texts.length - 1; i >= 0; i -= 1) {
      if (/\d{4,6}/.test(texts[i])) {
        orderIndex = i
        break
      }
    }
    if (orderIndex < 0) continue
    const rawName = texts.slice(0, orderIndex + 1).join('')
    const orderNo = extractOrderNo(rawName)
    if (!orderNo) continue
    let price: number | null = null
    for (let i = orderIndex + 1; i < texts.length; i += 1) {
      const text = texts[i].replace(/[元¥￥]/g, '')
      if (!PRICE_PATTERN.test(text) || text.length > 4) continue
      price = Number(text)
      break
    }
    const tail = texts.slice(orderIndex + 1).join('')
    rows.push(makeRow(rawName, price, '', tail, band.center))
  }
  return rows
}

// ===== 无表头版式（券商渠道：序号/券商/户类型/卡种/单价/要求，无订单编号）=====

type PositionalKey = 'seq' | 'broker' | 'limit' | 'card' | 'price' | 'requirement'

interface PositionalColumn {
  key: PositionalKey
  left: number
  right: number
}

/** 竖沟最小宽度：至少 24px，且不小于整表宽度的 4%（真实样本竖沟 169-386px） */
const MIN_GUTTER_PX = 24
const MIN_GUTTER_RATIO = 0.04
const SHORT_INT_PATTERN = /^\d{1,3}$/
/** 标题带的排单日期区间：12.26-12.27 / 12.26-12.27日排单计划 */
const DATE_RANGE_PATTERN = /(\d{1,2}[.\-/]\d{1,2})\s*[-–—~至到]\s*(\d{1,2}[.\-/]\d{1,2})/

function columnOfPositional(word: OcrWord, columns: PositionalColumn[]): PositionalKey | null {
  const center = wordCenterX(word)
  for (const column of columns) {
    if (center >= column.left && center < column.right) return column.key
  }
  return null
}

/**
 * 序号列特征：左起一列，几乎全是小整数且按 y 严格递增（首值 ≤2、末值 ≤30）。
 * 不用「逐行 +1」判定——空行（只有序号、没有单价）会被剔除，序号因此可能跳号。
 */
function isSequenceColumn(words: OcrWord[]): boolean {
  const values = [...words]
    .filter((word) => SHORT_INT_PATTERN.test(normalizeCellText(word.text)))
    .sort((left, right) => wordCenterY(left) - wordCenterY(right))
    .map((word) => Number(normalizeCellText(word.text)))
  if (values.length < 3) return false
  if (values[0] > 2 || values[values.length - 1] > 30) return false
  for (let index = 1; index < values.length; index += 1) {
    if (values[index] <= values[index - 1]) return false
  }
  return true
}

/**
 * 无表头版式切列：整表竖沟中点即列边界。
 * 真实样本 3093x733 共 5 条 169-386px 竖沟，正好切出 6 列。
 */
export function detectPositionalColumns(words: OcrWord[]): PositionalColumn[] | null {
  const maxX = words.reduce((max, word) => Math.max(max, word.x1), 0)
  if (maxX <= 0) return null
  const minGap = Math.max(MIN_GUTTER_PX, maxX * MIN_GUTTER_RATIO)
  const boundaries = xGaps(words)
    .filter((gap) => gap.end - gap.start >= minGap)
    .map((gap) => (gap.start + gap.end) / 2)
    .sort((left, right) => left - right)
  // 至少 4 列（3 条沟）才值得按位置解析，否则交回整行文本兜底
  if (boundaries.length < 3) return null

  const columns: PositionalColumn[] = []
  let left = 0
  for (const boundary of boundaries) {
    columns.push({ key: 'seq', left, right: boundary })
    left = boundary
  }
  columns.push({ key: 'seq', left, right: Number.POSITIVE_INFINITY })
  return classifyPositionalColumns(columns, words)
}

/** 列语义按内容签名判定，不依赖表头文字 */
function classifyPositionalColumns(columns: PositionalColumn[], words: OcrWord[]): PositionalColumn[] | null {
  const buckets = columns.map((column) => ({
    column,
    words: words.filter((word) => {
      const center = wordCenterX(word)
      return center >= column.left && center < column.right
    })
  }))
  const ratio = (list: OcrWord[], predicate: (text: string) => boolean): number =>
    list.length === 0 ? 0 : list.filter((word) => predicate(normalizeCellText(word.text))).length / list.length

  const seqIndex = buckets.findIndex(
    (bucket) => ratio(bucket.words, (text) => SHORT_INT_PATTERN.test(text)) >= 0.6 && isSequenceColumn(bucket.words)
  )

  // 单价列：除序号列外数字占比最高的一列（并列取更靠右的，价格不会个位数）
  let priceIndex = -1
  let priceRatio = 0
  buckets.forEach((bucket, index) => {
    if (index === seqIndex) return
    const numeric = ratio(bucket.words, (text) => parsePriceText(text) !== null)
    if (numeric < 0.5) return
    if (numeric >= priceRatio) {
      priceRatio = numeric
      priceIndex = index
    }
  })
  if (priceIndex <= 0) return null

  const keys: PositionalKey[] = buckets.map((_, index) => (index === priceIndex ? 'price' : 'seq'))
  const lastIndex = buckets.length - 1
  if (lastIndex !== priceIndex && lastIndex !== seqIndex) keys[lastIndex] = 'requirement'

  const middles: number[] = []
  for (let index = seqIndex >= 0 ? seqIndex + 1 : 0; index < priceIndex; index += 1) {
    if (keys[index] === 'seq') middles.push(index)
  }
  if (middles.length === 0) return null
  keys[middles[0]] = 'broker'

  const rest = middles.slice(1)
  if (rest.length > 0) {
    // 含「卡」比例最高的一列是卡种，其余按顺序当户类型（户数限制/基金户/面签）
    let cardIndex = rest[0]
    let cardRatio = -1
    for (const index of rest) {
      const value = ratio(buckets[index].words, (text) => text.includes('卡'))
      if (value > cardRatio) {
        cardRatio = value
        cardIndex = index
      }
    }
    for (const index of rest) keys[index] = index === cardIndex ? 'card' : 'limit'
  }

  return columns.map((column, index) => ({ ...column, key: keys[index] }))
}

/** 标题带里的排单日期（只做提示，不参与匹配） */
function positionalDateHint(bands: Band[], firstRowCenter: number, window: number): string {
  const titleWords = bands
    .filter((band) => band.center < firstRowCenter - window)
    .flatMap((band) => [...band.words].sort((left, right) => left.x0 - right.x0).map((word) => word.text))
  if (titleWords.length === 0) return ''
  const matched = smartJoinWords(titleWords).match(DATE_RANGE_PATTERN)
  return matched ? `${matched[1]}-${matched[2]}` : ''
}

/**
 * 无表头版式解析：列位置切分 + 单价行锚点聚类 + 底部备注。
 * 行锚点仍取「单价列能解析出数字的文本带」，空行（只有序号）自动跳过。
 */
export function parsePositionalSheet(
  words: OcrWord[],
  bands: Band[],
  lineHeight: number
): SheetParseResult | null {
  // 标题带是跨列的合并单元格（如「12.26-12.27日排单计划」），底部备注带又只有左列有字，
  // 两者都会糊掉真实竖沟；切列与列语义只取「像数据行」的文本带。
  const dataBands = bands
    .slice(1)
    .filter(
      (band) =>
        band.words.length >= 3 && band.words.some((word) => parsePriceText(word.text) !== null)
    )
  const gutterWords = dataBands.length >= 2 ? dataBands.flatMap((band) => band.words) : words
  const columns = detectPositionalColumns(gutterWords.length > 0 ? gutterWords : words)
  if (!columns) return null
  const priceColumn = columns.find((column) => column.key === 'price')
  if (!priceColumn) return null

  const anchorBands = bands.filter((band) =>
    band.words.some(
      (word) => columnOfPositional(word, columns) === 'price' && parsePriceText(word.text) !== null
    )
  )
  if (anchorBands.length < 2) return null

  const pitches = anchorBands
    .slice(1)
    .map((band, index) => band.center - anchorBands[index].center)
    .filter((gap) => gap > 0)
  const pitch = pitches.length > 0 ? median(pitches) : lineHeight * 2
  const window = Math.max(lineHeight * 0.8, pitch * 0.6)

  const assigned = new Map<Band, OcrWord[]>(anchorBands.map((band) => [band, []]))
  const leftovers: OcrWord[] = []
  for (const band of bands) {
    for (const word of band.words) {
      let nearest: Band | null = null
      let nearestDistance = Number.POSITIVE_INFINITY
      for (const anchor of anchorBands) {
        const distance = Math.abs(wordCenterY(word) - anchor.center)
        if (distance < nearestDistance) {
          nearestDistance = distance
          nearest = anchor
        }
      }
      if (nearest && nearestDistance <= window) assigned.get(nearest)?.push(word)
      else leftovers.push(word)
    }
  }

  const warnings: string[] = []
  const rows: SheetRow[] = []
  for (const anchor of anchorBands) {
    const cells = new Map<PositionalKey, OcrWord[]>()
    for (const word of assigned.get(anchor) ?? []) {
      const key = columnOfPositional(word, columns)
      if (!key) continue
      const bucket = cells.get(key)
      if (bucket) bucket.push(word)
      else cells.set(key, [word])
    }
    const broker = joinCell(cells.get('broker') ?? [], lineHeight)
    const limitType = joinCell(cells.get('limit') ?? [], lineHeight)
    const cardType = joinCell(cells.get('card') ?? [], lineHeight)
    const requirement = joinCell(cells.get('requirement') ?? [], lineHeight)
    const seq = joinCell(cells.get('seq') ?? [], lineHeight)
    const price = parseCellPrice(cells.get('price') ?? [])
    if (!broker && !cardType && !limitType) {
      warnings.push('存在未识别出券商/卡种的数据行')
      continue
    }
    const row: SheetRow = {
      orderNo: '',
      productName: '',
      rawName: '',
      price,
      requirement,
      settlement: '',
      y: anchor.center,
      broker,
      limitType,
      cardType
    }
    row.businessKey = positionalBusinessKey(row)
    // rawName 先拼好：标题后缀要据此判定数据单/立返单
    row.rawName = [seq, broker, limitType, cardType, price === null ? '' : String(price), requirement]
      .filter(Boolean)
      .join(' ')
    row.productName = positionalTitle(row)
    if (price === null) warnings.push(`产品「${row.productName}」未识别到有效单价`)
    rows.push(row)
  }
  if (rows.length === 0) return null

  const noteWords = leftovers.filter((word) => wordCenterY(word) > anchorBands[anchorBands.length - 1].center)
  const noteBands = groupBands(noteWords, Math.max(6, lineHeight * 0.6))
  const notes: SheetNote[] = []
  for (const band of noteBands) {
    const text = smartJoinWords(
      [...band.words].sort((left, right) => left.x0 - right.x0).map((word) => word.text)
    )
    const note = buildNote(text, rows)
    if (note) notes.push(note)
    else warnings.push(`未识别的备注：${text}`)
  }

  const dateHint = positionalDateHint(bands, anchorBands[0].center, window)
  warnings.unshift('未识别到表头，已按「序号/券商/户类型/卡种/单价/要求」列位置解析')

  return {
    headerFound: false,
    rows,
    notes,
    warnings,
    format: 'positional',
    ...(dateHint ? { dateHint } : {})
  }
}

// ===== 第三种版式（项目名称/单价/交单格式/备注 + 分组横幅，无编号）=====

/** 名称里允许出现但不算「未解释文字」的固定词（户类型/动作/常见噪声） */
const NAME_NOISE =
  /不限制|不限三|不限3|限制3户|限制三户|限三|限3|基金户|面签|双开|入金|养老金|任意卡|任意|信用卡|传图|传截图|截图|数据|结算|立返|证券|银行|开户|账户|一类户|二类户|三方|存管|一拖|订阅版|开通|企业微信|企微|手填|版|卡|户|[A-Za-z0-9]/g

/**
 * 名称里「无法用已知词解释」的中文片段：把券商/户类型/卡种/限定语与固定噪声词全部剥掉，
 * 剩下仍有 2 个以上连续中文，说明 OCR 把字读错了（如「中信建设不限三作意卡基人户」）。
 * 宁可多判不可漏判：解释不了的名字一律转人工，绝不写进产品。
 */
function unexplainedNameRun(name: string, known: string[]): string {
  let rest = name.toLowerCase()
  for (const token of known) {
    const needle = token.toLowerCase()
    if (needle) rest = rest.split(needle).join(' ')
  }
  rest = rest.replace(NAME_NOISE, ' ')
  return (rest.match(/[\u4e00-\u9fa5]{2,}/g) ?? []).join('/')
}

/** 名称里非中文/字母数字的字符比例（OCR 乱码判定） */
function garbledRatio(input: string): number {
  const chars = [...normalizeCellText(input)].filter((char) => char.trim())
  if (chars.length === 0) return 1
  const bad = chars.filter((char) => !/[\u4e00-\u9fa5A-Za-z0-9]/.test(char)).length
  return bad / chars.length
}

/** 单元格词的平均置信度；没有置信度信息返回 null（视为未知，不据此判不可靠） */
function cellConfidence(words: OcrWord[]): number | null {
  const values = words
    .map((word) => word.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** 整表 OCR 质量：词级置信度中位数低于下限时判 low（词太少时不判，避免误伤） */
function sheetOcrQuality(words: OcrWord[]): 'ok' | 'low' {
  const values = words
    .map((word) => word.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (values.length < 10) return 'ok'
  return median(values) < MIN_CELL_CONFIDENCE ? 'low' : 'ok'
}

/**
 * 第三种版式的行：从「项目名称」切出券商/户类型/卡种/限定语，并判定 OCR 可靠性。
 * 可靠性不达标（认不出券商、名称乱码、置信度过低、单价缺失）时标 unreliable，
 * 由服务层转人工——宁可不出行，也不把错字名称或错误价格写进产品。
 */
function applyTaggedRowFields(
  row: SheetRow,
  nameWords: OcrWord[],
  priceWords: OcrWord[],
  options: { trustedText?: boolean } = {}
): void {
  const name = row.rawName
  const { broker, rest } = splitBrokerPrefix(name)
  row.broker = broker
  row.limitType = normalizeLimitType(rest)
  row.cardType = normalizeCardType(rest)
  row.qualifier = extractQualifier(name, `${broker}${row.limitType}${row.cardType}`)
  row.businessKey = positionalBusinessKey(row)
  row.productName = positionalTitle(row)

  const reasons: string[] = []
  if (!broker) reasons.push('未能从项目名称识别出券商')
  // 文本通道是人工/工具整理过的原文，不存在 OCR 错字，不做乱码与「未解释片段」判定
  if (!options.trustedText) {
    if (garbledRatio(name) > MAX_GARBLED_RATIO) reasons.push(`项目名称疑似识别错误（「${name}」）`)
    const unexplained = unexplainedNameRun(name, [
      broker,
      row.limitType,
      row.cardType,
      ...qualifierParts(name, `${broker}${row.limitType}${row.cardType}`)
    ])
    if (unexplained) reasons.push(`项目名称含无法识别的内容（「${unexplained}」）`)
  }
  const nameConfidence = cellConfidence(nameWords)
  if (nameConfidence !== null && nameConfidence < MIN_CELL_CONFIDENCE) {
    reasons.push(`项目名称识别置信度过低（${Math.round(nameConfidence)}）`)
  }
  if (row.price === null) {
    reasons.push('未识别到有效单价')
  } else {
    const priceConfidence = cellConfidence(priceWords)
    if (priceConfidence !== null && priceConfidence < MIN_CELL_CONFIDENCE) {
      reasons.push(`单价识别置信度过低（${Math.round(priceConfidence)}）`)
    }
  }
  if (reasons.length > 0) {
    row.unreliable = true
    row.unreliableReason = reasons.join('；')
  }
}

/**
 * 第三种版式的表内文本带分类：重复表头 / 分组横幅 / 备注。
 * 横幅只记区块标记（不产出行、不报警告）；表内整行注释（可能在任何两行之间）按备注收下。
 */
function collectTaggedExtras(
  leftovers: OcrWord[],
  rows: SheetRow[],
  lineHeight: number
): { sections: SheetSection[]; notes: SheetNote[]; warnings: string[] } {
  const sections: SheetSection[] = []
  const notes: SheetNote[] = []
  const warnings: string[] = []
  for (const band of groupBands(leftovers, Math.max(6, lineHeight * 0.6))) {
    const text = smartJoinWords(
      [...band.words].sort((left, right) => left.x0 - right.x0).map((word) => word.text)
    )
    if (!text) continue
    // 同一张表按区块重复出现表头：属于结构，不是行也不是备注
    if (HEADER_NAME_WORDS.test(text) && HEADER_TAIL_WORDS.test(text)) continue
    // 整带没有任何单价才可能是横幅/备注；带单价的说明是没能归行的数据，必须提示
    if (band.words.some((word) => parsePriceText(word.text) !== null)) {
      warnings.push(`存在未归属的数据行：${text}`)
      continue
    }
    if (text.length <= SECTION_MAX_CHARS && SECTION_PATTERN.test(text)) {
      sections.push({ text, y: band.center })
      continue
    }
    // 第三种版式的整表注释常常没有「备注/停单」这类关键字，未命中关键字时按普通备注收下
    notes.push(buildNote(text, rows) ?? { type: 'remark', text, names: [], orderNos: [], appliesToAll: false })
  }
  return { sections, notes, warnings }
}

// ===== 文本价格表（markdown / TSV / CSV 粘贴或上传，不经过 OCR）=====

/** markdown 标题（# / ## / ### …）：文本版式的区块标题 */
const HEADING_PATTERN = /^\s{0,3}#{1,6}\s*(.+?)\s*#*\s*$/
/** markdown 表格分隔行：|------|------| */
const SEPARATOR_CELL = /^:?-{2,}:?$/

/** 文本归一化：BOM / 换行 / 全角竖线 / 全角空格 / NBSP */
export function normalizeSheetText(input: string): string {
  return String(input ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[｜│]/g, '|')
    .replace(/[\u00a0\u3000]/g, ' ')
}

/** 一行文本 → 单元格；不是表格行返回 null（竖线优先，其次制表符/逗号 CSV） */
function splitTextRow(line: string): string[] | null {
  if (line.includes('|')) {
    const trimmed = line.replace(/^\s*\|/, '').replace(/\|\s*$/, '')
    const cells = trimmed.split('|').map((cell) => cell.trim())
    return cells.length >= 2 ? cells : null
  }
  if (line.includes('\t')) {
    const cells = line.split('\t').map((cell) => cell.trim())
    return cells.length >= 2 ? cells : null
  }
  const commaCells = line.split(',').map((cell) => cell.trim())
  // 4 列以上的 CSV 才当表格，避免把带半角逗号的备注拆碎
  return commaCells.length >= 4 ? commaCells : null
}

/** 文本表头：识别「项目名称 / 单价 / 交单格式 / 备注」各列下标 */
function detectTextHeader(cells: string[]): { columns: Partial<Record<ColumnKey, number>>; width: number } | null {
  const columns: Partial<Record<ColumnKey, number>> = {}
  cells.forEach((cell, index) => {
    const text = normalizeCellText(cell)
    if (!text) return
    const token = HEADER_TOKENS.find((item) => item.pattern.test(text)) ?? TAGGED_HEADER_TOKENS.find((item) => item.pattern.test(text))
    if (!token || columns[token.key] !== undefined) return
    columns[token.key] = index
  })
  if (columns.name === undefined || columns.price === undefined) return null
  return { columns, width: cells.length }
}

/**
 * 文本价格表解析：markdown 表格 / TSV / CSV 粘贴或上传。
 *
 * 与截图通道共用 tagged 的全部语义（券商/户类型/卡种/限定语、四段业务键、
 * 标题分配、分组横幅、跨列备注），区别只在于数据来源是文本而不是 OCR 词，
 * 因此不需要坐标、行聚类与置信度判定，也不会出现 OCR 错字。
 */
export function parseSheetText(input: string): SheetParseResult {
  const warnings: string[] = []
  const rows: SheetRow[] = []
  const notes: SheetNote[] = []
  const sections: SheetSection[] = []
  let columns: Partial<Record<ColumnKey, number>> = {}
  let headerWidth = 0
  let headerFound = false
  const lines = normalizeSheetText(input).split('\n')

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim()
    if (!line) return
    const lineNo = index + 1
    const cells = splitTextRow(line)

    if (cells) {
      if (cells.every((cell) => SEPARATOR_CELL.test(cell))) return
      const header = detectTextHeader(cells)
      if (header) {
        columns = header.columns
        headerWidth = header.width
        headerFound = true
        return
      }
      if (!headerFound) {
        warnings.push(`第 ${lineNo} 行表格出现在表头之前，已跳过`)
        return
      }
      // 标签列（私聊/换/新增）在部分行会多出一列，按「表头列数 +1」识别并丢弃
      let values = cells
      if (cells.length === headerWidth + 1) {
        values = cells.slice(1)
      } else if (cells.length !== headerWidth) {
        warnings.push(`第 ${lineNo} 行列数与表头不一致（表头 ${headerWidth} 列，本行 ${cells.length} 列），已跳过`)
        return
      }
      const nameCell = values[columns.name as number] ?? ''
      const priceCell = values[columns.price as number] ?? ''
      const requirement = columns.requirement === undefined ? '' : values[columns.requirement] ?? ''
      const settlement = columns.settlement === undefined ? '' : values[columns.settlement] ?? ''
      if (!nameCell) {
        warnings.push(`第 ${lineNo} 行缺少项目名称，已跳过`)
        return
      }
      const row = makeRow(nameCell, parsePriceText(priceCell), requirement, settlement, -lineNo)
      applyTaggedRowFields(row, [], [], { trustedText: true })
      rows.push(row)
      return
    }

    // 标题行：短标题且不带备注语义 → 区块标记；其余按整表备注收下
    const heading = HEADING_PATTERN.exec(line)
    if (heading) {
      const text = heading[1].trim()
      if (!headerFound) {
        // 表头之前的标题是文档标题/渠道名（# 12.29康华项目表 / ## app），
        // 与截图通道一致不计入分组；只有带备注语义的才收下
        const note = buildNote(text, rows)
        if (note) notes.push(note)
        return
      }
      if (!classifyNoteText(text) && text.length <= SECTION_MAX_CHARS) {
        sections.push({ text, y: -lineNo })
      } else {
        notes.push(buildNote(text, rows) ?? { type: 'remark', text, names: [], orderNos: [], appliesToAll: false })
      }
      return
    }

    // 非表格、非标题的自由文本：备注候选
    notes.push(buildNote(line, rows) ?? { type: 'remark', text: line, names: [], orderNos: [], appliesToAll: false })
  })

  if (!headerFound) {
    return {
      headerFound: false,
      rows: [],
      notes: [],
      warnings: ['未能从文本中识别到价格表表头（需包含「项目名称」与「单价」两列）'],
      format: 'tagged'
    }
  }
  if (rows.length === 0) warnings.push('价格表未解析出任何数据行')
  const broken = rows.filter((row) => row.unreliable)
  if (broken.length > 0) {
    warnings.push(`${broken.length} 行无法识别券商或单价，已转人工确认，不会写入产品`)
  }
  return {
    headerFound: true,
    rows,
    notes,
    warnings,
    format: 'tagged',
    ...(sections.length > 0 ? { sections } : {})
  }
}

/**
 * 解析价格表 OCR 结果。
 * 纯函数：相同输入必得相同输出，便于单测固化为回归用例。
 */
export function parsePriceSheet(payload: SheetOcrPayload): SheetParseResult {
  const warnings: string[] = []
  const words = (payload.words ?? [])
    .map((word) => ({ ...word, text: normalizeCellText(word.text) }))
    .filter(
      (word) =>
        word.text &&
        [word.x0, word.y0, word.x1, word.y1].every((value) => Number.isFinite(value))
    )

  if (words.length === 0) {
    return { headerFound: false, rows: [], notes: [], warnings: ['未识别到价格表文字'] }
  }

  const lineHeight = median(words.map((word) => Math.abs(word.y1 - word.y0))) || 20
  const bands = groupBands(words, Math.max(6, lineHeight * 0.6))
  const header = detectHeader(bands)
  const quality = sheetOcrQuality(words)
  const qualityFlag = quality === 'low' ? { ocrQuality: 'low' as const } : {}

  if (!header) {
    // 无表头版式（券商渠道：序号/券商/户类型/卡种/单价/要求，无订单编号）
    const positional = parsePositionalSheet(words, bands, lineHeight)
    if (positional) {
      return { ...positional, ...qualityFlag, warnings: [...warnings, ...positional.warnings] }
    }
    const rows = parseFallbackRows(bands)
    if (rows.length === 0) {
      return {
        headerFound: false,
        rows: [],
        notes: [],
        warnings: ['未识别到价格表表头与数据行'],
        ...qualityFlag
      }
    }
    warnings.push('未识别到表头，已按整行文本解析（要求/结算方式可能为空）')
    return { headerFound: false, rows, notes: [], warnings, format: 'standard', ...qualityFlag }
  }

  // 版式判定：标准表头已带「要求/结算」列 → standard（老行为）；
  // 只有标准表头缺这两列、且出现「交单格式/备注」这类第三种版式词时才判 tagged。
  const taggedHeader = !header.anchors.has('requirement') && !header.anchors.has('settlement') && header.tagged.size > 0
  const format: SheetFormat = taggedHeader ? 'tagged' : 'standard'
  const headerAnchors: Map<ColumnKey, ColumnAnchor> = taggedHeader
    ? new Map<ColumnKey, ColumnAnchor>([...header.anchors, ...header.tagged])
    : header.anchors

  const dataBands = bands.slice(header.index + 1)
  const ranges = computeRanges(headerAnchors, dataBands.flatMap((band) => band.words))
  const anchorBands: Band[] = []
  for (const band of dataBands) {
    const hasPrice = band.words.some(
      (word) => columnOf(word, ranges) === 'price' && parsePriceText(word.text) !== null
    )
    if (hasPrice) anchorBands.push(band)
  }
  if (anchorBands.length === 0) {
    const rows = parseFallbackRows(dataBands)
    warnings.push('单价列未识别到数字，已按整行文本解析')
    return { headerFound: true, rows, notes: [], warnings, format: 'standard' }
  }

  const pitches = anchorBands
    .slice(1)
    .map((band, index) => band.center - anchorBands[index].center)
    .filter((gap) => gap > 0)
  const pitch = pitches.length > 0 ? median(pitches) : lineHeight * 2
  const window = Math.max(lineHeight * 0.8, pitch * 0.6)

  const assigned = new Map<Band, OcrWord[]>(anchorBands.map((band) => [band, []]))
  const leftovers: OcrWord[] = []
  for (const band of dataBands) {
    for (const word of band.words) {
      let nearest: Band | null = null
      let nearestDistance = Number.POSITIVE_INFINITY
      for (const anchor of anchorBands) {
        const distance = Math.abs(wordCenterY(word) - anchor.center)
        if (distance < nearestDistance) {
          nearestDistance = distance
          nearest = anchor
        }
      }
      // 行窗口内的词归属最近的行锚点（要求列换行因此自动归并）；窗口外落入备注区
      if (nearest && nearestDistance <= window) {
        assigned.get(nearest)?.push(word)
      } else {
        leftovers.push(word)
      }
    }
  }

  const rows: SheetRow[] = []
  for (const anchor of anchorBands) {
    const cellWords = assigned.get(anchor) ?? []
    const columns = new Map<ColumnKey, OcrWord[]>()
    for (const word of cellWords) {
      const key = columnOf(word, ranges)
      if (!key) continue
      const bucket = columns.get(key)
      if (bucket) bucket.push(word)
      else columns.set(key, [word])
    }
    const nameWords = columns.get('name') ?? []
    const priceWords = columns.get('price') ?? []
    const rawName = joinCell(nameWords, lineHeight)
    const price = parseCellPrice(priceWords)
    const requirement = joinCell(columns.get('requirement') ?? [], lineHeight)
    const settlement = joinCell(columns.get('settlement') ?? [], lineHeight)
    if (!rawName) {
      warnings.push('存在未识别到订单名称的数据行')
      continue
    }
    // 第三种版式单价不可用时不写警告，交给 unreliable → 单行转人工（提示更具体）
    if (price === null && format !== 'tagged') {
      warnings.push(`订单「${rawName}」未识别到有效单价`)
    }
    const row = makeRow(rawName, price, requirement, settlement, anchor.center)
    if (format === 'tagged') applyTaggedRowFields(row, nameWords, priceWords)
    rows.push(row)
  }

  let notes: SheetNote[] = []
  let sections: SheetSection[] = []
  if (format === 'tagged') {
    const extras = collectTaggedExtras(leftovers, rows, lineHeight)
    notes = extras.notes
    sections = extras.sections
    warnings.push(...extras.warnings)
    const broken = rows.filter((row) => row.unreliable)
    if (broken.length > 0) {
      warnings.push(`${broken.length} 行识别不可靠（名称或单价存疑），已转人工确认，不会写入产品`)
    }
  } else {
    const noteWords = leftovers.filter((word) => wordCenterY(word) > anchorBands[anchorBands.length - 1].center)
    const noteBands = groupBands(noteWords, Math.max(6, lineHeight * 0.6))
    for (const band of noteBands) {
      const text = smartJoinWords(
        [...band.words].sort((a, b) => a.x0 - b.x0).map((word) => word.text)
      )
      const note = buildNote(text, rows)
      if (note) notes.push(note)
      else warnings.push(`未识别的备注：${text}`)
    }
  }

  if (rows.length === 0) warnings.push('价格表未解析出任何数据行')

  return {
    headerFound: true,
    rows,
    notes,
    warnings,
    format,
    ...(sections.length > 0 ? { sections } : {}),
    ...qualityFlag
  }
}

/** 供 UI 展示的日期前缀（价格表首行日期），无则空串 */
export function sheetDateHint(rows: SheetRow[]): string {
  for (const row of rows) {
    const date = extractDatePrefix(row.rawName)
    if (date) return date
  }
  return ''
}
