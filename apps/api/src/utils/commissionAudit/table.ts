/**
 * 佣金审单：券商报表截图 → 结构化明细行（纯函数，无 IO）
 *
 * 真实样本（`码上通营销签约明细表`，1807x1280）用阿里云 OCR 的「表格模式」拿到网格：
 * 表头共两行（`序号 | 活动编号：全部 | 网点编号：全部` + `保证金账号 | 券商编号 | 券商名称 |
 * 券商营业部编号 | 券商营业部名称 | 客户名称 | 银行卡号 | 开户日期 | 营销人员编号`）。
 *
 * 解析策略：
 * 1) 只在「表头行」里按文字定位列，不按列序号硬编码 —— 不同券商报表列数/顺序会变；
 * 2) 表头之下逐行取值，整行关键字段全空则跳过；
 * 3) 每个字段做格式校验（卡号/账号/日期/编号），不合法的字段进 lowConfidenceFields，
 *    原文照常保留，绝不填默认值；
 * 4) 词级置信度可用时（阿里云返回 blockConfidence），低于阈值同样标为低置信。
 *
 * 已知 OCR 噪声（真实样本）：
 * - 序号列与相邻列粘连：`序号=2` 被读成 `21`，保证金账号前多出 1 位（`4`+`88880790****2072`）；
 *   序号异常只做提示（序号不参与匹配），账号前缀比对待 mask.ts 的 1 位容错。
 */
import type { CommissionAuditRow } from './types.js'
import { brokerKeyOf } from './broker.js'
import { normalizeMaskedNumber } from './mask.js'

/** OCR 词块（含置信度） */
export interface OcrBlock {
  text: string
  confidence?: number
}

/** 表格单元格：行列均为 0 起，span 用于合并单元格 */
export interface TableGridCell {
  row: number
  col: number
  rowSpan: number
  colSpan: number
  text: string
}

export interface TableGrid {
  rowCount: number
  colCount: number
  cells: TableGridCell[]
}

/** 字段键 */
type FieldKey =
  | 'seq'
  | 'activityCode'
  | 'branchCode'
  | 'branchName'
  | 'brokerCode'
  | 'brokerName'
  | 'customerName'
  | 'bankCardNo'
  | 'marginAccount'
  | 'openDate'
  | 'salespersonCode'
  | 'amount'

/** 字段中文名（用于把低置信字段翻译成前端可读文案） */
const FIELD_LABELS: Record<FieldKey, string> = {
  seq: '序号',
  activityCode: '活动编号',
  branchCode: '券商营业部编号',
  branchName: '券商营业部名称',
  brokerCode: '券商编号',
  brokerName: '券商名称',
  customerName: '客户名称',
  bankCardNo: '银行卡号',
  marginAccount: '保证金账号',
  openDate: '开户日期',
  salespersonCode: '营销人员编号',
  amount: '金额',
}

/**
 * 表头文字 → 字段。顺序即优先级：
 * 「券商营业部名称」必须先于「券商名称」判定，否则会被后者吃掉。
 */
const HEADER_RULES: Array<{ key: FieldKey; test: (text: string) => boolean }> = [
  { key: 'branchCode', test: (text) => text.includes('营业部编号') },
  { key: 'branchName', test: (text) => text.includes('营业部名称') || text.includes('营业部') && text.includes('名称') },
  { key: 'brokerCode', test: (text) => text.includes('券商编号') || text === '券商代码' },
  { key: 'brokerName', test: (text) => text.includes('券商名称') || text === '券商' },
  { key: 'customerName', test: (text) => text.includes('客户名称') || text.includes('客户姓名') || text === '姓名' },
  { key: 'bankCardNo', test: (text) => text.includes('银行卡号') || text === '卡号' },
  { key: 'marginAccount', test: (text) => text.includes('保证金账号') || text.includes('资金账号') || text.includes('保证金账户') },
  { key: 'openDate', test: (text) => text.includes('开户日期') || text.includes('开户时间') },
  { key: 'salespersonCode', test: (text) => text.includes('营销人员') || text.includes('营销员') || text.includes('客户经理') },
  { key: 'seq', test: (text) => text === '序号' },
  { key: 'activityCode', test: (text) => text.includes('活动编号') },
  { key: 'amount', test: (text) => (text.includes('金额') || text.includes('佣金') || text.includes('推广费')) },
]

/** 词级置信度低于该值时标为低置信（真实样本噪声行 88、正常行 99） */
export const LOW_CONFIDENCE_THRESHOLD = 80

const DATE_PATTERN = /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/
/** 脱敏卡号/账号：至少 8 位可见数字，中间允许一段脱敏符 */
const MASKED_NUMBER_PATTERN = /^\d{8,}\*+\d{3,8}$/
const PLAIN_NUMBER_PATTERN = /^\d{12,25}$/

function compactText(input: string): string {
  return String(input ?? '').replace(/[\s\u3000]/g, '')
}

/** 单元格文字 → 表头字段（未命中返回 null） */
function headerFieldOf(text: string): FieldKey | null {
  const value = compactText(text)
  if (!value) return null
  for (const rule of HEADER_RULES) {
    if (rule.test(value)) return rule.key
  }
  return null
}

interface HeaderMapping {
  /** 表头所在行号（取最后一个命中行，兼容「序号」独占一行、其余列在下一行） */
  row: number
  /** 字段 → 列号 */
  columns: Map<FieldKey, number>
}

/** 在网格中定位表头：必须能定位到券商名称 + 客户名称 + 卡号/账号，否则视为未找到 */
function detectHeader(grid: TableGrid): HeaderMapping | null {
  // 表头可能横跨两行：先按行收集，再合并（后出现的行覆盖先出现的同名列）
  const byRow = new Map<number, Map<FieldKey, number>>()
  for (const cell of grid.cells) {
    const field = headerFieldOf(cell.text)
    if (!field) continue
    const rowMap = byRow.get(cell.row) ?? new Map<FieldKey, number>()
    if (!rowMap.has(field)) rowMap.set(field, cell.col)
    byRow.set(cell.row, rowMap)
  }
  if (byRow.size === 0) return null

  const rows = [...byRow.keys()].sort((a, b) => a - b)
  const merged = new Map<FieldKey, number>()
  let headerRow = rows[0]
  for (const row of rows) {
    const rowMap = byRow.get(row) as Map<FieldKey, number>
    for (const [field, col] of rowMap) merged.set(field, col)
    // 关键列齐备时即认定为表头（避免把数据行里偶尔出现的「姓名」当表头）
    if (merged.has('brokerName') && merged.has('customerName') && (merged.has('bankCardNo') || merged.has('marginAccount'))) {
      headerRow = row
      break
    }
  }
  if (!merged.has('brokerName') || !merged.has('customerName')) return null
  if (!merged.has('bankCardNo') && !merged.has('marginAccount')) return null
  return { row: headerRow, columns: merged }
}

/** 单元格置信度：取与之文字匹配的词块最低置信度；无词块信息返回 null（不据此判低） */
function cellConfidence(text: string, blocks: OcrBlock[]): number | null {
  const target = compactText(text)
  if (!target || blocks.length === 0) return null
  const hits = blocks.filter((block) => {
    const value = compactText(block.text)
    if (!value) return false
    return value === target || (target.length >= 2 && (value.includes(target) || target.includes(value)))
  })
  const values = hits
    .map((block) => block.confidence)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (values.length === 0) return null
  return Math.min(...values)
}

/** 按列号取该行单元格文字（合并单元格按起始列归属） */
function cellTextAt(grid: TableGrid, row: number, col: number): string {
  for (const cell of grid.cells) {
    if (cell.row > row || cell.row + cell.rowSpan - 1 < row) continue
    if (cell.col > col || cell.col + cell.colSpan - 1 < col) continue
    return String(cell.text ?? '').trim()
  }
  return ''
}

interface RowFields {
  values: Partial<Record<FieldKey, string>>
  /** 字段 → 原始单元格文本（置信度判定用） */
  raw: Partial<Record<FieldKey, string>>
}

/** 读取一行数据：按表头列映射取值 */
function readRowFields(grid: TableGrid, row: number, columns: Map<FieldKey, number>): RowFields {
  const values: Partial<Record<FieldKey, string>> = {}
  for (const [field, col] of columns) {
    const text = cellTextAt(grid, row, col)
    if (text) values[field] = text
  }
  return { values, raw: { ...values } }
}

/** 金额文本 → 数字（元）；无法解析返回 null */
function parseAmount(text: string | undefined): number | null {
  if (!text) return null
  const cleaned = compactText(text).replace(/[¥￥元,，]/g, '')
  const matched = cleaned.match(/-?\d+(?:\.\d{1,2})?/)
  if (!matched) return null
  const value = Number(matched[0])
  return Number.isFinite(value) ? value : null
}

/** 单字段校验：返回低置信原因（空数组表示通过） */
function validateFields(values: Partial<Record<FieldKey, string>>): { low: string[]; warnings: string[] } {
  const low: string[] = []
  const warnings: string[] = []

  const broker = compactText(values.brokerName ?? '')
  if (!broker) low.push(FIELD_LABELS.brokerName)
  else if (brokerKeyOf(broker).length < 2) low.push(FIELD_LABELS.brokerName)

  const customer = compactText(values.customerName ?? '')
  if (!customer) low.push(FIELD_LABELS.customerName)
  else if (!/^[\u4e00-\u9fa5*]{2,6}$/.test(customer)) low.push(FIELD_LABELS.customerName)

  const card = compactText(values.bankCardNo ?? '')
  if (card) {
    const normalized = normalizeMaskedNumber(card)
    if (!MASKED_NUMBER_PATTERN.test(normalized) && !PLAIN_NUMBER_PATTERN.test(normalized)) {
      low.push(FIELD_LABELS.bankCardNo)
    }
  }

  const account = compactText(values.marginAccount ?? '')
  if (account) {
    const normalized = normalizeMaskedNumber(account)
    if (!MASKED_NUMBER_PATTERN.test(normalized) && !PLAIN_NUMBER_PATTERN.test(normalized)) {
      low.push(FIELD_LABELS.marginAccount)
    }
  }

  const openDate = compactText(values.openDate ?? '')
  if (openDate && !DATE_PATTERN.test(openDate)) low.push(FIELD_LABELS.openDate)

  const seq = compactText(values.seq ?? '')
  if (seq && !/^\d{1,3}$/.test(seq)) {
    warnings.push(`序号识别异常（「${seq}」），序号不参与匹配`)
  }

  return { low, warnings }
}

export interface ParseGridResult {
  rows: CommissionAuditRow[]
  /** 该图的解析提醒（表头缺失、跳过行等） */
  warnings: string[]
  headerFound: boolean
}

/**
 * 网格 → 明细行。imageIndex 用于行标识与多图溯源。
 */
export function parseCommissionGrid(
  grid: TableGrid,
  imageIndex: number,
  blocks: OcrBlock[] = []
): ParseGridResult {
  const warnings: string[] = []
  const header = detectHeader(grid)
  if (!header) {
    return { rows: [], warnings: ['未在截图中识别到「券商名称 / 客户名称 / 银行卡号」表头'], headerFound: false }
  }

  const rows: CommissionAuditRow[] = []
  let dataRowIndex = 0
  for (let row = header.row + 1; row < grid.rowCount; row += 1) {
    const { values, raw } = readRowFields(grid, row, header.columns)
    const broker = compactText(values.brokerName ?? '')
    const customer = compactText(values.customerName ?? '')
    const card = compactText(values.bankCardNo ?? '')
    const account = compactText(values.marginAccount ?? '')
    // 整行关键字段全空：多为空白行/表尾，直接跳过
    if (!broker && !customer && !card && !account) continue
    // 重复表头行（有些报表每页重复表头）
    if (broker && /券商名称|营业部名称/.test(broker) && /客户/.test(customer)) continue
    // 只有序号、没有业务字段的汇总行
    if (!broker && !customer) {
      warnings.push(`第 ${dataRowIndex + 1} 行缺少券商名称与客户名称，已跳过`)
      dataRowIndex += 1
      continue
    }

    const { low, warnings: rowWarnings } = validateFields(values)
    // 低置信：格式校验之外，再叠加词块置信度
    for (const field of header.columns.keys()) {
      const text = raw[field]
      if (!text) continue
      const confidence = cellConfidence(text, blocks)
      const label = FIELD_LABELS[field]
      if (confidence !== null && confidence < LOW_CONFIDENCE_THRESHOLD && !low.includes(label)) {
        low.push(label)
        rowWarnings.push(`${label}识别置信度偏低（${Math.round(confidence)}）`)
      }
    }

    const rawText = Object.values(values).filter(Boolean).join(' | ')
    rows.push({
      rowKey: `${imageIndex}-${dataRowIndex}`,
      imageIndex,
      rowIndex: dataRowIndex,
      seqNo: compactText(values.seq ?? ''),
      brokerName: broker,
      brokerKey: brokerKeyOf(broker),
      branchName: compactText(values.branchName ?? ''),
      brokerCode: compactText(values.brokerCode ?? ''),
      branchCode: compactText(values.branchCode ?? ''),
      customerName: customer,
      bankCardNo: card,
      marginAccount: account,
      openDate: compactText(values.openDate ?? ''),
      salespersonCode: compactText(values.salespersonCode ?? ''),
      amount: parseAmount(values.amount),
      lowConfidenceFields: low,
      warnings: rowWarnings,
      rawText,
    })
    dataRowIndex += 1
  }

  if (rows.length === 0) warnings.push('表头识别成功，但没有解析出任何数据行')
  return { rows, warnings, headerFound: true }
}

/** 多图解析：行标识带上图序，警告带上图名 */
export function parseCommissionGrids(
  grids: Array<{ imageIndex: number; fileName: string; grid: TableGrid; blocks: OcrBlock[] }>
): { rows: CommissionAuditRow[]; warnings: string[] } {
  const rows: CommissionAuditRow[] = []
  const warnings: string[] = []
  for (const item of grids) {
    const parsed = parseCommissionGrid(item.grid, item.imageIndex, item.blocks)
    for (const warning of parsed.warnings) {
      warnings.push(grids.length > 1 ? `「${item.fileName}」${warning}` : warning)
    }
    rows.push(...parsed.rows)
  }
  return { rows, warnings }
}
