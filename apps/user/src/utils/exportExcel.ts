/**
 * Excel 导出公共能力：分页拉全量、工作簿骨架、触发下载。
 * 交单中心与佣金信息共用同一套实现，避免导出格式、下载链路各自分叉。
 */
import type ExcelJS from 'exceljs'
import { saveBlob } from '@promo/shared/utils/download'

/** 导出单页条数：与订单列表 pageSize 上限（100）一致 */
export const EXPORT_PAGE_SIZE = 100
/** 安全上限：100 页 × 100 条 = 1 万条；超出时提示缩小筛选范围 */
export const EXPORT_MAX_PAGES = 100
export const EXPORT_MAX_RECORDS = EXPORT_PAGE_SIZE * EXPORT_MAX_PAGES
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export interface ExportPage<T> {
  list: T[]
  total: number
}

/**
 * 分页拉取筛选条件下的全量记录（不是当前页）：
 * - 按 id 去重，避免导出期间数据变动造成重复行；
 * - 首页 total 已超上限时立即抛错，不继续翻页，防止一次拉爆内存。
 */
export async function fetchAllPagedRecords<T extends { id: string }>(
  fetchPage: (page: number, pageSize: number) => Promise<ExportPage<T>>,
  overLimitMessage = `导出数据量超过 ${EXPORT_MAX_RECORDS} 条，请缩小筛选范围后再试`
): Promise<T[]> {
  const all: T[] = []
  const seen = new Set<string>()

  for (let page = 1; page <= EXPORT_MAX_PAGES; page += 1) {
    const { list, total } = await fetchPage(page, EXPORT_PAGE_SIZE)
    if (page === 1 && total > EXPORT_MAX_RECORDS) {
      throw new Error(overLimitMessage)
    }

    list.forEach((record) => {
      if (seen.has(record.id)) return
      seen.add(record.id)
      all.push(record)
    })

    if (list.length < EXPORT_PAGE_SIZE || all.length >= total) break
  }

  if (all.length > EXPORT_MAX_RECORDS) {
    throw new Error(overLimitMessage)
  }
  return all
}

export interface ExportWorkbookOptions {
  sheetName: string
  /** 首行大标题（含筛选口径） */
  title: string
  /** 次行说明（导出时间 / 记录数） */
  metaText: string
  headers: string[]
  rows: (string | number)[][]
  columnWidths?: number[]
  /** 从 1 开始的列号：这些列按金额格式（0.00）展示 */
  moneyColumns?: number[]
}

/** 生成统一骨架的工作簿：标题行 + 说明行 + 表头行 + 数据行（冻结前 3 行） */
export async function buildExportWorkbook(
  options: ExportWorkbookOptions
): Promise<ExcelJS.Workbook> {
  const exceljsModule = await import('exceljs')
  const workbook = new exceljsModule.Workbook()
  const worksheet = workbook.addWorksheet(options.sheetName)
  const lastColumn = worksheet.getColumn(options.headers.length).letter

  const titleRow = worksheet.addRow([options.title])
  worksheet.mergeCells(`A1:${lastColumn}1`)
  titleRow.font = { bold: true, size: 14 }

  const metaRow = worksheet.addRow([options.metaText])
  worksheet.mergeCells(`A2:${lastColumn}2`)
  metaRow.font = { color: { argb: 'FF6B7280' }, size: 11 }

  const headerRow = worksheet.addRow(options.headers)
  headerRow.font = { bold: true }
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E8D8' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })

  options.rows.forEach((row) => {
    worksheet.addRow(row)
  })

  options.columnWidths?.forEach((width, index) => {
    worksheet.getColumn(index + 1).width = width
  })
  options.moneyColumns?.forEach((column) => {
    worksheet.getColumn(column).numFmt = '#,##0.00'
  })
  worksheet.views = [{ state: 'frozen', ySplit: 3 }]

  return workbook
}

/** 写出 xlsx 并触发浏览器下载 */
export async function saveExportWorkbook(
  workbook: ExcelJS.Workbook,
  fileName: string
): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer()
  saveBlob(new Blob([buffer], { type: XLSX_MIME }), fileName)
}
