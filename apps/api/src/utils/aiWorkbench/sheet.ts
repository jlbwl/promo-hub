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
import type {
  OcrWord,
  SheetNote,
  SheetNoteType,
  SheetOcrPayload,
  SheetParseResult,
  SheetRow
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

/** 备注关键字 → 备注类型（取行内最靠前的关键字分类） */
const NOTE_KEYWORDS: Array<{ type: SheetNoteType; keys: string[] }> = [
  { type: 'price_change', keys: ['价格变动', '价格调整', '调价'] },
  { type: 'offline', keys: ['停单'] },
  { type: 'file_replace', keys: ['换资料', '换文件', '换码'] },
  { type: 'new', keys: ['新增'] },
  { type: 'remark', keys: ['备注', '说明'] }
]

const PRICE_PATTERN = /^\d{1,5}(?:\.\d{1,2})?$/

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

/** 表头带 + 各列表头锚点 */
function detectHeader(bands: Band[]): { index: number; anchors: Map<ColumnKey, ColumnAnchor> } | null {
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index]
    const anchors = new Map<ColumnKey, ColumnAnchor>()
    for (const word of band.words) {
      const text = normalizeCellText(word.text)
      if (!text) continue
      const token = HEADER_TOKENS.find((item) => item.pattern.test(text))
      if (!token) continue
      const current = anchors.get(token.key)
      if (current) {
        current.left = Math.min(current.left, word.x0)
        current.right = Math.max(current.right, word.x1)
      } else {
        anchors.set(token.key, { left: word.x0, right: word.x1 })
      }
    }
    if (!anchors.has('name') || !anchors.has('price')) continue
    if (anchors.size < 2) continue
    return { index, anchors }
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
    .map((word) => normalizeCellText(word.text).replace(/[元¥￥]/g, ''))
    .filter((text) => PRICE_PATTERN.test(text))
  if (candidates.length === 0) return null
  const value = Number(candidates[0])
  if (!Number.isFinite(value) || value < 0 || value > 10000) return null
  return value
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

  if (!header) {
    const rows = parseFallbackRows(bands)
    if (rows.length === 0) {
      return { headerFound: false, rows: [], notes: [], warnings: ['未识别到价格表表头与数据行'] }
    }
    warnings.push('未识别到表头，已按整行文本解析（要求/结算方式可能为空）')
    return { headerFound: false, rows, notes: [], warnings }
  }

  const dataBands = bands.slice(header.index + 1)
  const ranges = computeRanges(header.anchors, dataBands.flatMap((band) => band.words))
  const anchorBands: Band[] = []
  for (const band of dataBands) {
    const hasPrice = band.words.some(
      (word) => columnOf(word, ranges) === 'price' && PRICE_PATTERN.test(normalizeCellText(word.text))
    )
    if (hasPrice) anchorBands.push(band)
  }
  if (anchorBands.length === 0) {
    const rows = parseFallbackRows(dataBands)
    warnings.push('单价列未识别到数字，已按整行文本解析')
    return { headerFound: true, rows, notes: [], warnings }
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
    const rawName = joinCell(columns.get('name') ?? [], lineHeight)
    const price = parseCellPrice(columns.get('price') ?? [])
    const requirement = joinCell(columns.get('requirement') ?? [], lineHeight)
    const settlement = joinCell(columns.get('settlement') ?? [], lineHeight)
    if (!rawName) {
      warnings.push('存在未识别到订单名称的数据行')
      continue
    }
    if (price === null) {
      warnings.push(`订单「${rawName}」未识别到有效单价`)
    }
    rows.push(makeRow(rawName, price, requirement, settlement, anchor.center))
  }

  const noteWords = leftovers.filter((word) => wordCenterY(word) > anchorBands[anchorBands.length - 1].center)
  const noteBands = groupBands(noteWords, Math.max(6, lineHeight * 0.6))
  const notes: SheetNote[] = []
  for (const band of noteBands) {
    const text = smartJoinWords(
      [...band.words].sort((a, b) => a.x0 - b.x0).map((word) => word.text)
    )
    const note = buildNote(text, rows)
    if (note) notes.push(note)
    else warnings.push(`未识别的备注：${text}`)
  }

  if (rows.length === 0) warnings.push('价格表未解析出任何数据行')

  return { headerFound: true, rows, notes, warnings }
}

/** 供 UI 展示的日期前缀（价格表首行日期），无则空串 */
export function sheetDateHint(rows: SheetRow[]): string {
  for (const row of rows) {
    const date = extractDatePrefix(row.rawName)
    if (date) return date
  }
  return ''
}
