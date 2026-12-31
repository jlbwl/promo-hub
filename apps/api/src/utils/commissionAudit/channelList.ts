/**
 * 佣金审单：渠道「合格数据清单」解析（纯函数）
 *
 * 渠道经理手上另一种常见凭证不是券商报表，而是渠道自己维护的清单，表头形如：
 * `日期 | 项目名称 | 证券名称 | 姓名 | 号码 | 卡号/营业部（限三需要交） | 渠道 | 单位 | 数据反馈 | 是否结算 | 编号`
 *
 * 与券商报表的差异：
 * - 券商列叫「证券名称」，值是简称（`中泰`/`中金`/`国投`/`3251上海`），不是「XX证券股份有限公司」；
 * - 姓名是明文（不脱敏），号码是手机号（可能只留 `135-7621` 这类可见段）；
 * - 「卡号/营业部」列实际是 6 位营业部代码，不是银行卡号；
 * - 多一列「数据反馈」，只有「合格」的行才应该进入审核。
 *
 * 因此这里单独一套表头识别与行解析，产出与券商报表同一套 CommissionAuditRow，
 * 让后续匹配/预览/确认流程完全复用。OCR 表格、按行切分识别、粘贴/CSV/Markdown 导入
 * 三条来源共用同一套「值 → 字段」判定，口径不会分叉。
 */
import type { CommissionAuditRow } from './types.js'
import type { TableGrid } from './table.js'
import { brokerKeyOf, isBrokerLike } from './broker.js'

/** 去掉所有空白与不可见字符（表头/单元格里 OCR 常插入空格） */
function compactText(input: string): string {
  return String(input ?? '').replace(/[\s\u3000]/g, '')
}

/** 渠道清单的表头列 */
export type ChannelField =
  | 'date'
  | 'projectName'
  | 'brokerName'
  | 'customerName'
  | 'phone'
  | 'branchOffice'
  | 'feedback'

export interface ChannelHeader {
  row: number
  columns: Map<ChannelField, number>
  colCount: number
}

const FIELD_LABELS: Record<ChannelField, string> = {
  date: '日期',
  projectName: '项目名称',
  brokerName: '证券名称',
  customerName: '姓名',
  phone: '号码',
  branchOffice: '卡号/营业部',
  feedback: '数据反馈',
}

/** 表头文字 → 字段（兼容空格、`V` 下拉箭头、括号说明） */
export function channelFieldOf(text: string): ChannelField | null {
  const value = compactText(text).replace(/[vV▼]/g, '')
  if (!value) return null
  if (value.includes('项目名称')) return 'projectName'
  if (value.includes('证券名称') || value === '券商' || value === '证券') return 'brokerName'
  if (value.includes('姓名') || value === '客户名称') return 'customerName'
  if (value.includes('号码') || value.includes('手机')) return 'phone'
  if (value.includes('卡号') || value.includes('营业部')) return 'branchOffice'
  if (value.includes('数据反馈') || value === '反馈') return 'feedback'
  if (value.startsWith('日期')) return 'date'
  return null
}

/**
 * 按「值的长相」判断它属于哪个字段。
 *
 * 为什么需要：低分辨率截图的表格竖线经常被判错，同一行里各单元格的列号会整体漂移
 * （真实样本：表头「姓名」在第 4 列，数据行的姓名却落在第 5 列、号码落在第 6 列）。
 * 只按表头列号读会把姓名读成号码，进而匹配到错误的人。这里用值的形状做二次判定，
 * 表头列号只在「值的长相不矛盾」时采信，绝不为了对上而放宽姓名/券商校验。
 */
export function classifyChannelCell(text: string): ChannelField | null {
  const value = compactText(text).replace(/[vV▼]/g, '')
  if (!value) return null
  // 表头文字本身不参与数据判定（OCR 常把表头行重复识别到数据区）
  if (channelFieldOf(value)) return null
  if (/合格|无数据|未合格|待反馈/.test(value)) return 'feedback'
  if (/^\d{1,2}[.\-/月]\d{1,2}$/.test(value)) return 'date'
  if (isBrokerLike(value)) return 'brokerName'
  if (/^[\d*＊xX-]{4,20}$/.test(value)) {
    const digits = value.replace(/\D/g, '')
    if (digits.length >= 7 || value.length >= 11) return 'phone'
    if (/^\d{4,8}$/.test(value)) return 'branchOffice'
    return null
  }
  if (/^\d{4,8}$/.test(value)) return 'branchOffice'
  if (/数据单|一拖|三方|开户|入金/.test(value)) return 'projectName'
  if (/^[\u4e00-\u9fa5*]{2,4}$/.test(value)) return 'customerName'
  return null
}

/** 定位渠道清单表头：必须有「证券名称 + 姓名 + 号码/卡号」三列 */
export function detectChannelListHeader(grid: TableGrid): ChannelHeader | null {
  const rows = [...new Set(grid.cells.map((cell) => cell.row))].sort((a, b) => a - b)
  const columns = new Map<ChannelField, number>()
  let headerRow = rows[0] ?? 0
  for (const row of rows) {
    const cells = grid.cells.filter((cell) => cell.row === row).sort((a, b) => a.col - b.col)
    for (const cell of cells) {
      const field = channelFieldOf(cell.text)
      if (field && !columns.has(field)) columns.set(field, cell.col)
    }
    if (columns.has('brokerName') && columns.has('customerName') && (columns.has('phone') || columns.has('branchOffice'))) {
      headerRow = row
      break
    }
  }
  if (!columns.has('brokerName') || !columns.has('customerName')) return null
  if (!columns.has('phone') && !columns.has('branchOffice')) return null
  return { row: headerRow, columns, colCount: grid.colCount }
}

/** 一行内的单元格（按列号升序，保留合并跨度） */
interface RowCell {
  col: number
  colSpan: number
  text: string
}

function rowCells(grid: TableGrid, row: number): RowCell[] {
  return grid.cells
    .filter((cell) => cell.row <= row && cell.row + cell.rowSpan - 1 >= row)
    .map((cell) => ({ col: cell.col, colSpan: cell.colSpan, text: cell.text }))
    .sort((a, b) => a.col - b.col)
}

/**
 * 读一行各字段：先按表头列号取（权威），值的长相与字段矛盾时让位；
 * 再按值的形状补齐表头列号读不到的字段（解决列漂移）。
 */
function readRowFields(cells: RowCell[], header: ChannelHeader): Map<ChannelField, string> {
  const picked = new Map<ChannelField, string>()
  for (const [field, col] of header.columns) {
    const cell = cells.find((item) => item.col <= col && item.col + item.colSpan - 1 >= col)
    if (!cell) continue
    const value = compactText(cell.text)
    if (!value) continue
    // 表头单元格常被 OCR 判成跨行（rowSpan 覆盖到数据行），读到的会是「号码」这类表头文字
    if (channelFieldOf(value)) continue
    const kind = classifyChannelCell(value)
    if (kind !== null && kind !== field) continue
    picked.set(field, value)
  }
  for (const cell of cells) {
    const value = compactText(cell.text)
    const field = classifyChannelCell(value)
    if (!field || picked.has(field)) continue
    picked.set(field, value)
  }
  return picked
}

export interface ParsedChannelRow {
  row: CommissionAuditRow
  /** 数据反馈不是「合格」时为 false，不允许进入审核 */
  qualified: boolean
}

/**
 * 「数据反馈」是否为合格：空值视为合格（表里可能没填），
 * 但「未合格 / 不合格」必须明确排除 —— 不能因为包含「合格」两个字就放行。
 */
export function isQualifiedFeedback(feedback: string): boolean {
  const value = String(feedback ?? '').trim()
  if (!value) return true
  if (/未合格|不合格/.test(value)) return false
  return value.includes('合格')
}

export interface ChannelRowInput {
  imageIndex: number
  rowIndex: number
  rowKey: string
  /** 数据来源：截图 / 粘贴 / CSV 导入，用于在预览里标注 */
  source?: CommissionAuditRow['source']
}

/**
 * 字段值 → 审单行（表格识别、按行识别、粘贴导入共用）。
 *
 * 只有能定位到「姓名或号码或券商」的行才会输出：全空的行是 OCR 把多行并成一行后的残渣，
 * 带上也不会命中任何人，留在预览里只会让操作者误以为在审一批真实数据。
 */
export function buildChannelRow(
  fields: Map<ChannelField, string>,
  input: ChannelRowInput
): ParsedChannelRow | null {
  const brokerName = fields.get('brokerName') ?? ''
  const customerName = fields.get('customerName') ?? ''
  const phone = fields.get('phone') ?? ''
  if (!customerName && !phone && !brokerName) return null
  const feedback = fields.get('feedback') ?? ''
  const date = fields.get('date') ?? ''
  const projectName = fields.get('projectName') ?? ''
  const branchCode = fields.get('branchOffice') ?? ''
  const warnings: string[] = []
  if (!customerName) warnings.push('OCR 未还原出客户姓名（该行与相邻行合并），无法匹配')
  if (!phone) warnings.push('OCR 未还原出手机号')
  return {
    qualified: isQualifiedFeedback(feedback),
    row: {
      rowKey: input.rowKey,
      imageIndex: input.imageIndex,
      rowIndex: input.rowIndex,
      seqNo: '',
      brokerName,
      brokerKey: brokerName ? brokerKeyOf(brokerName) : '',
      branchName: '',
      brokerCode: '',
      branchCode,
      customerName,
      bankCardNo: '',
      marginAccount: '',
      openDate: normalizeChannelDate(date),
      salespersonCode: '',
      amount: null,
      phone,
      feedback,
      projectName,
      source: input.source ?? 'image',
      lowConfidenceFields: [
        ...(brokerName ? [] : [FIELD_LABELS.brokerName]),
        ...(customerName ? [] : [FIELD_LABELS.customerName]),
      ],
      warnings,
      rawText: [date, projectName, brokerName, customerName, phone, branchCode, feedback].filter(Boolean).join(' '),
    },
  }
}

export interface ParsedChannelList {
  rows: ParsedChannelRow[]
  /** 未能还原出姓名/号码而被丢弃的行数（分辨率过低导致多行合并） */
  skipped: number
}

/** 渠道清单网格 → 审单行。行标识沿用 `图序-行序`。 */
export function parseChannelListGrid(grid: TableGrid, imageIndex: number): ParsedChannelList {
  const header = detectChannelListHeader(grid)
  if (!header) return { rows: [], skipped: 0 }
  const result: ParsedChannelRow[] = []
  let skipped = 0
  let dataRowIndex = 0
  for (let row = header.row + 1; row < grid.rowCount; row += 1) {
    const cells = rowCells(grid, row)
    if (cells.length === 0) continue
    const parsed = buildChannelRow(readRowFields(cells, header), {
      imageIndex,
      rowIndex: dataRowIndex,
      rowKey: `${imageIndex}-${dataRowIndex}`,
      source: 'image',
    })
    if (!parsed) {
      skipped += 1
      continue
    }
    result.push(parsed)
    dataRowIndex += 1
  }
  return { rows: result, skipped }
}

/**
 * 单行文本 → 审单行（按行切分 OCR 的产物）。
 *
 * 逐行识别只会给出一串按列顺序排列的词（`12.1 中行三方一拖三数据单 国投 吴春晓 137****0485 322496 …`），
 * 没有列坐标可用，因此按「值的形状」逐个认领字段：同一字段只取第一个命中，
 * 认不出的词直接丢弃（渠道/单位/结算状态等本来就不参与匹配）。
 */
export function parseChannelRowText(text: string, input: ChannelRowInput): ParsedChannelRow | null {
  const tokens = String(text ?? '')
    .split(/[\s|,，\t]+/)
    .map((token) => token.trim())
    .filter(Boolean)
  const fields = new Map<ChannelField, string>()
  for (const token of tokens) {
    const field = classifyChannelCell(token)
    if (!field || fields.has(field)) continue
    fields.set(field, token)
  }
  return buildChannelRow(fields, input)
}

/**
 * 日期归一化：`11.29` / `12.1` / `2026-11-29` / `2026/12/1` → `YYYYMMDD`。
 * 只给「月.日」时年份按当前年补。
 */
export function normalizeChannelDate(input: string, now = new Date()): string {
  const value = String(input ?? '').trim()
  const full = value.match(/^(\d{4})\s*[.\-/年]\s*(\d{1,2})\s*[.\-/月]\s*(\d{1,2})/)
  if (full) {
    const month = Number(full[2])
    const day = Number(full[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${full[1]}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`
    }
    return ''
  }
  const matched = value.match(/(\d{1,2})\s*[.\-/月]\s*(\d{1,2})/)
  if (!matched) return ''
  const month = Number(matched[1])
  const day = Number(matched[2])
  if (month < 1 || month > 12 || day < 1 || day > 31) return ''
  return `${now.getFullYear()}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`
}
