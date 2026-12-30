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

/** 表头映射：列语义 + 列数基准（续页继承时用于列结构比对） */
export interface HeaderMapping {
  /** 表头所在行号（取最后一个命中行，兼容「序号」独占一行、其余列在下一行） */
  row: number
  /** 字段 → 列号 */
  columns: Map<FieldKey, number>
  /** 表头页的表格总列数 */
  colCount: number
}

/**
 * 表头兜底别名：只在「逐格精确命中」失败后启用，用于 OCR 把表头拆字/近似字的情况
 * （`银行卡 号`、`银行卡` + `号` 分两格）。保守起见，已识别到的字段不再被别名覆盖。
 */
const HEADER_ALIASES: Array<{ key: FieldKey; test: (text: string) => boolean }> = [
  { key: 'branchCode', test: (text) => text.includes('营业部') && text.includes('编号') },
  { key: 'branchName', test: (text) => text.includes('营业部') && (text.includes('名称') || text === '营业部') },
  { key: 'brokerName', test: (text) => text.includes('券商') && (text.includes('名称') || text.includes('全称')) },
  { key: 'customerName', test: (text) => text.includes('客户') },
  { key: 'bankCardNo', test: (text) => text.includes('卡号') },
  { key: 'marginAccount', test: (text) => text.includes('保证金') || text.includes('资金账') },
  { key: 'openDate', test: (text) => text.includes('开户日') },
  { key: 'salespersonCode', test: (text) => text.includes('营销') || text.includes('客户经理') },
]

/** 相邻格拼接的最大格数：表头被拆成 2-3 格时仍能拼回原词 */
const MAX_HEADER_JOIN_CELLS = 3

/** 判断一行是否已凑齐「可作为表头」的关键列 */
function isHeaderComplete(columns: Map<FieldKey, number>): boolean {
  if (!columns.has('brokerName') || !columns.has('customerName')) return false
  return columns.has('bankCardNo') || columns.has('marginAccount')
}

/**
 * 在网格中定位表头：必须能定位到券商名称 + 客户名称 + 卡号/账号，否则视为未找到。
 *
 * 兼容三种 OCR 噪声：
 * - 表头横跨两行（`序号` 独占一行、其余列在下一行）→ 逐行合并；
 * - 表头文字带空格/被拆行（`银行卡 号`）→ 格内空白先压缩再匹配；
 * - 表头被拆成相邻两格（`银行卡` | `号`）→ 相邻格拼接 + 别名兜底。
 */
export function detectHeaderMapping(grid: TableGrid): HeaderMapping | null {
  const byRow = new Map<number, TableGridCell[]>()
  for (const cell of grid.cells) {
    if (!compactText(cell.text)) continue
    const list = byRow.get(cell.row) ?? []
    list.push(cell)
    byRow.set(cell.row, list)
  }
  if (byRow.size === 0) return null

  const rows = [...byRow.keys()].sort((a, b) => a - b)
  const merged = new Map<FieldKey, number>()
  let headerRow = rows[0]
  for (const row of rows) {
    const cells = [...(byRow.get(row) ?? [])].sort((a, b) => a.col - b.col)
    // pass A：逐格精确命中
    for (const cell of cells) {
      const field = headerFieldOf(cell.text)
      if (field && !merged.has(field)) merged.set(field, cell.col)
    }
    // pass B：相邻格拼接（兼容表头被拆格），只补尚未识别的字段
    for (let index = 0; index < cells.length; index += 1) {
      const parts = [compactText(cells[index].text)]
      const limit = Math.min(index + MAX_HEADER_JOIN_CELLS, cells.length)
      for (let next = index + 1; next < limit; next += 1) {
        parts.push(compactText(cells[next].text))
        const label = parts.join('')
        const field = headerFieldOf(label) ?? HEADER_ALIASES.find((alias) => alias.test(label))?.key ?? null
        if (field && !merged.has(field)) merged.set(field, cells[index].col)
      }
    }
    // 关键列齐备时即认定为表头（避免把数据行里偶尔出现的「姓名」当表头）
    if (isHeaderComplete(merged)) {
      headerRow = row
      break
    }
  }
  if (!isHeaderComplete(merged)) return null
  return { row: headerRow, columns: merged, colCount: grid.colCount }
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

/**
 * 客户名称是否可用：2-6 位汉字/脱敏符，且不能是纯汉字单字（截断）。
 * 明文姓名（部分券商导出未脱敏）同样接受。
 */
export function isUsableCustomerName(value: string): boolean {
  return /^[\u4e00-\u9fa5*]{2,6}$/.test(compactText(value))
}

/** 脱敏姓名片段：1 个汉字 + 1-3 个 `*` + 0-2 个汉字（`鲁*锋` / `周*` / `朱*`） */
const MASKED_NAME_TAIL = /[\u4e00-\u9fa5]\*{1,3}[\u4e00-\u9fa5]{0,2}$/

/**
 * 从「券商营业部名称」尾部还原客户名称。
 *
 * 真实样本里 OCR 会把客户名称并进营业部名称单元格（`…证券营周*`、`…营业部刘*滔`），
 * 此时客户名称列为空。营业部名称本身不会以「姓+*」结尾，所以从尾部按最短合规片段
 * 还原是确定性的重新切分，不涉及任何猜测；还原结果会在预览里显式标注来源。
 */
function customerNameFromBranch(branchName: string): string {
  if (!branchName) return ''
  for (let length = 2; length <= 6; length += 1) {
    if (branchName.length < length) break
    const tail = branchName.slice(-length)
    if (/^[\u4e00-\u9fa5]\*{1,3}[\u4e00-\u9fa5]{0,2}$/.test(tail) && MASKED_NAME_TAIL.test(tail)) return tail
  }
  return ''
}

/**
 * 客户名称列的粘连清理：
 * - 单元格以「营业部名称末字」开头（`…证券营` + `营瞿*伟`）→ 去掉重复的首字；
 * - 客户名称列为空/被截断（`丁`）→ 尝试从营业部名称尾部还原。
 *
 * 还原动作进 recoveredFields，由前端显式标注「已从营业部名称还原」，不静默改写。
 */
function normalizeCustomerName(
  customer: string,
  branch: string
): { value: string; recovered: boolean; note: string } {
  let value = customer
  let note = ''
  // 首字重复：上一列末尾字符被并进本列
  if (value.length > 2 && branch.endsWith(value.slice(0, 1))) {
    const trimmed = value.slice(1)
    if (trimmed.includes('*') || /^[\u4e00-\u9fa5]{2,4}$/.test(trimmed)) {
      value = trimmed
      note = `去除了与营业部名称粘连的首字「${customer.slice(0, 1)}」`
    }
  }
  if (isUsableCustomerName(value)) return { value, recovered: Boolean(note), note }
  const fromBranch = customerNameFromBranch(branch)
  if (fromBranch) {
    return {
      value: fromBranch,
      recovered: true,
      note: `客户名称列为空/被截断，已从「券商营业部名称」尾部还原为「${fromBranch}」`,
    }
  }
  return { value, recovered: false, note }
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
  /** 本页自身识别到的表头；续页继承时为 null */
  header: HeaderMapping | null
}

/** 续页继承表头的参数 */
export interface ParseGridOptions {
  /** 本页无表头时使用的表头映射（来自表头页） */
  inherited?: HeaderMapping
  /** 表头页列数：与本页列数不一致时按「列结构不匹配」处理 */
  inheritedColCount?: number
  /** 表头来源图序（1 起，仅用于提示文案） */
  headerSourceIndex?: number
}

/** 列对齐时参与统计的数据行数（够用即可，避免被表尾噪声影响） */
const ALIGN_SAMPLE_ROWS = 8

/** 字段值的「形状」：只用于续页列对齐的投票，不参与字段校验 */
const FIELD_SHAPES: Partial<Record<FieldKey, (text: string) => boolean>> = {
  marginAccount: (text) => isNumberLike(text),
  bankCardNo: (text) => isNumberLike(text),
  openDate: (text) => DATE_PATTERN.test(text),
  salespersonCode: (text) => /^\d{6,12}$/.test(text),
  brokerCode: (text) => /^\d{1,5}$/.test(text),
  branchCode: (text) => /^\d{1,6}$/.test(text),
  brokerName: (text) => text.includes('证券') && text.length >= 4,
  branchName: (text) => text.includes('营业部') || text.includes('证券营') || text.includes('分公司'),
  customerName: (text) => /^[\u4e00-\u9fa5*]{2,6}$/.test(text),
}

/** 脱敏卡号/账号或长数字：形状判断（日期 8 位、营销编号 8 位都不算） */
function isNumberLike(text: string): boolean {
  const value = normalizeMaskedNumber(text)
  return MASKED_NUMBER_PATTERN.test(value) || PLAIN_NUMBER_PATTERN.test(value)
}

export interface ColumnAlignment {
  columns: Map<FieldKey, number>
  /** 依据「卡号 + 开户日期 + 券商名称」都对齐成功才算可信 */
  confident: boolean
  /** 调整过的列（用于提示文案） */
  notes: string[]
}

/**
 * 续页列对齐：表头页与本页的列数/列起点可能不同（真实样本里同一张报表，
 * 表头页「券商营业部编号」被 OCR 拆成两格 → 多出 1 列，续页却是 10 列），
 * 此时直接套用表头页的列号会整体错位（卡号落到客户名称列）。
 *
 * 做法：用各字段的「值形状」（卡号/账号是脱敏长数字、开户日期是 8 位日期、
 * 券商名称含「证券」等）在本页数据上投票选列，距离表头页列号最近者优先。
 * 只有卡号 + 开户日期 + 券商名称都选到列时才认定对齐可信，否则仍按「列结构不匹配」转人工。
 */
export function alignContinuationColumns(base: HeaderMapping, grid: TableGrid): ColumnAlignment {
  const sampleRows: number[] = []
  for (let row = 0; row < grid.rowCount && sampleRows.length < ALIGN_SAMPLE_ROWS; row += 1) {
    const hasCell = grid.cells.some(
      (cell) => cell.row <= row && cell.row + cell.rowSpan - 1 >= row && compactText(cell.text)
    )
    if (hasCell) sampleRows.push(row)
  }

  const columns = new Map<FieldKey, number>(base.columns)
  const notes: string[] = []
  const decided = new Set<FieldKey>()
  for (const [field, baseCol] of base.columns) {
    const shape = FIELD_SHAPES[field]
    if (!shape || sampleRows.length === 0) continue
    let best: { col: number; ratio: number; distance: number } | null = null
    for (let col = 0; col < grid.colCount; col += 1) {
      let total = 0
      let hits = 0
      for (const row of sampleRows) {
        const text = compactText(cellTextAt(grid, row, col))
        if (!text) continue
        total += 1
        if (shape(text)) hits += 1
      }
      if (total === 0) continue
      const ratio = hits / total
      if (ratio < 0.6) continue
      const distance = Math.abs(col - baseCol)
      if (!best || ratio > best.ratio + 1e-9 || (Math.abs(ratio - best.ratio) < 1e-9 && distance < best.distance)) {
        best = { col, ratio, distance }
      }
    }
    if (!best) continue
    decided.add(field)
    if (best.col !== baseCol) {
      columns.set(field, best.col)
      notes.push(`${FIELD_LABELS[field]}：第 ${baseCol + 1} 列 → 第 ${best.col + 1} 列`)
    }
  }

  // 客户名称列本身没有稳定「形状」：若它落到了卡号/账号/日期等强形状字段的列上，
  // 说明本页根本没有独立的姓名列（姓名被 OCR 并进了营业部名称），直接让位，
  // 由营业部名称尾部还原逻辑处理，避免把卡号当成姓名。
  const nameCol = columns.get('customerName')
  if (nameCol !== undefined) {
    const occupied = ['bankCardNo', 'marginAccount', 'openDate', 'salespersonCode', 'brokerName']
      .map((field) => columns.get(field as FieldKey))
      .filter((col): col is number => col !== undefined)
    if (occupied.includes(nameCol)) columns.delete('customerName')
  }

  const brokerCol = columns.get('brokerName')
  const cardCol = columns.get('bankCardNo')
  const dateCol = columns.get('openDate')
  // 只有「券商名称 + 卡号 + 开户日期」都在本页数据上真的校验到了，才算对齐可信
  const confident = decided.has('brokerName') && decided.has('bankCardNo') && decided.has('openDate') &&
    brokerCol !== undefined && cardCol !== undefined && dateCol !== undefined &&
    cardCol !== dateCol && cardCol !== brokerCol
  return { columns, confident, notes }
}

/**
 * 网格 → 明细行。imageIndex 用于行标识与多图溯源。
 *
 * 有表头用自身表头；无表头（续页）用 options.inherited 继承；两者都没有时
 * 返回空行 + 可操作提示，由批次层汇总给操作者。
 */
export function parseCommissionGrid(
  grid: TableGrid,
  imageIndex: number,
  blocks: OcrBlock[] = [],
  options: ParseGridOptions = {}
): ParseGridResult {
  const warnings: string[] = []
  const ownHeader = detectHeaderMapping(grid)
  const header = ownHeader ?? options.inherited ?? null
  if (!header) {
    return {
      rows: [],
      warnings: ['未在本页识别到表头（券商名称/客户名称/银行卡号），也没有可继承的表头'],
      headerFound: false,
      header,
    }
  }

  const inherited = !ownHeader
  let structureIssue: string | undefined
  let columns = header.columns
  if (inherited) {
    warnings.push(`本页无表头，已按「第 ${options.headerSourceIndex ?? 1} 张」的表头列映射解析`)
    if (options.inheritedColCount !== undefined && options.inheritedColCount !== grid.colCount) {
      // 列数不一致：先用「值形状」在本页重新对齐，避免整体错位（卡号落到客户名称列）
      const alignment = alignContinuationColumns(header, grid)
      if (alignment.confident) {
        columns = alignment.columns
        warnings.push(
          alignment.notes.length > 0
            ? `本页列数与表头页不一致（表头 ${options.inheritedColCount} 列 / 本页 ${grid.colCount} 列），已按内容重新对齐：${alignment.notes.join('；')}`
            : `本页列数与表头页不一致（表头 ${options.inheritedColCount} 列 / 本页 ${grid.colCount} 列），已按内容核对各列位置一致`
        )
      } else {
        structureIssue = `列结构不匹配（表头 ${options.inheritedColCount} 列 / 本页 ${grid.colCount} 列），且无法按内容自动对齐，需人工核对`
        warnings.push(structureIssue)
      }
    }
  }

  const rows: CommissionAuditRow[] = []
  let dataRowIndex = 0
  // 续页从第 0 行开始就是数据；有表头页从表头下一行开始
  const startRow = inherited ? 0 : header.row + 1
  for (let row = startRow; row < grid.rowCount; row += 1) {
    const { values, raw } = readRowFields(grid, row, columns)
    const broker = compactText(values.brokerName ?? '')
    const recoveredNotes: string[] = []
    // 客户名称常被 OCR 并进「券商营业部名称」列：先做确定性的重新切分，再校验
    const nameFix = normalizeCustomerName(compactText(values.customerName ?? ''), compactText(values.branchName ?? ''))
    if (nameFix.note) {
      values.customerName = nameFix.value
      raw.customerName = nameFix.value
      recoveredNotes.push(nameFix.note)
    }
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
    if (recoveredNotes.length > 0) {
      // 还原字段已不再是低置信（值本身就是截图里的内容），但必须显式告知来源
      const index = low.indexOf(FIELD_LABELS.customerName)
      if (index >= 0 && customer) low.splice(index, 1)
      rowWarnings.push(...recoveredNotes)
    }
    // 低置信：格式校验之外，再叠加词块置信度
    for (const field of columns.keys()) {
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
      recoveredFields: recoveredNotes.length > 0 ? [FIELD_LABELS.customerName] : [],
      ...(structureIssue ? { structureIssue } : {}),
      warnings: rowWarnings,
      rawText,
    })
    dataRowIndex += 1
  }

  if (rows.length === 0) warnings.push('表头识别成功，但没有解析出任何数据行')
  return { rows, warnings, headerFound: true, header: ownHeader }
}

/** 无表头时的可操作提示：告诉操作者怎么补救，而不是直接失败 */
const NO_HEADER_HINT =
  '未在截图中识别到表头（券商名称/客户名称/银行卡号）。请连同带表头的首页截图一起上传（多页截图会按首页表头解析续页），或在预览里手动指定提供表头的截图'

/**
 * 多图解析：以「本批次第一张带表头的图」为表头基准，续页（无表头）按同一套列映射解析。
 *
 * - 行标识 `${imageIndex}-${rowIndex}` 能看出属于第几张图；
 * - 续页列数与表头页不一致时，该页所有行标 structureIssue（列结构不匹配），禁止自动审核；
 * - 全批次都没有表头时返回空行 + 可操作提示。
 */
export function parseCommissionGrids(
  grids: Array<{ imageIndex: number; fileName: string; grid: TableGrid; blocks: OcrBlock[] }>,
  options: { headerImageIndex?: number } = {}
): {
  rows: CommissionAuditRow[]
  warnings: string[]
  headerFound: boolean
  /** 实际使用的表头来源图序（0 起），无表头为 null */
  headerImageIndex: number | null
} {
  const rows: CommissionAuditRow[] = []
  const warnings: string[] = []
  if (grids.length === 0) return { rows, warnings, headerFound: false, headerImageIndex: null }

  const headers = grids.map((item) => detectHeaderMapping(item.grid))

  // 表头基准：显式指定的图优先，其次本批次第一张带表头的图
  const explicit = options.headerImageIndex
  let baseIndex = -1
  if (explicit !== undefined && Number.isInteger(explicit)) {
    baseIndex = headers.findIndex((header, index) => Boolean(header) && grids[index].imageIndex === explicit)
  }
  const explicitFound = baseIndex >= 0
  if (!explicitFound) baseIndex = headers.findIndex((header) => header !== null)
  if (explicit !== undefined && !explicitFound && baseIndex >= 0) {
    warnings.push(`指定的表头来源（第 ${explicit + 1} 张）未识别到表头，已改用「第 ${grids[baseIndex].imageIndex + 1} 张」`)
  }

  const baseHeader = baseIndex >= 0 ? headers[baseIndex] : null
  const baseGrid = baseIndex >= 0 ? grids[baseIndex] : null
  if (!baseHeader || !baseGrid) {
    return { rows, warnings: [NO_HEADER_HINT], headerFound: false, headerImageIndex: null }
  }
  const baseImageIndex = baseGrid.imageIndex + 1
  const multiImage = new Set(grids.map((item) => item.imageIndex)).size > 1

  for (let index = 0; index < grids.length; index += 1) {
    const item = grids[index]
    const inherited = headers[index] ? undefined : baseHeader
    const parsed = parseCommissionGrid(item.grid, item.imageIndex, item.blocks, {
      ...(inherited
        ? { inherited, inheritedColCount: baseHeader.colCount, headerSourceIndex: baseImageIndex }
        : {}),
    })
    for (const warning of parsed.warnings) {
      warnings.push(multiImage ? `「${item.fileName}」${warning}` : warning)
    }
    rows.push(...parsed.rows)
  }
  return { rows, warnings, headerFound: true, headerImageIndex: baseGrid.imageIndex }
}
