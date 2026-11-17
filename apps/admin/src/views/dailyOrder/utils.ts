/**
 * 每日收单：展示与 Excel 导出工具。
 * 导出直接基于当前查询返回的分组结果，不重新请求、不再筛选，保证与页面同源。
 */
import type ExcelJS from 'exceljs'
import { formatDate } from '@promo/shared/utils/helpers'
import { downloadWorkbook } from '../customer/utils'
import {
  auditResultText,
  displayProductPrice,
  formatTime,
  maskPhone,
  statusText,
} from '../commission/utils'
import type { DailyOrderResult } from './types'

export const DAILY_ORDER_EXPORT_HEADERS = [
  '日期',
  '渠道经理',
  '团队名称',
  '做单时间',
  '产品名称',
  '规格',
  '客户姓名',
  '手机号',
  '推广费(元)',
  '状态',
  '审核结果',
  '发放日期',
]

/** 默认查询日期：北京时间今天 */
export const todayDate = (): string => formatDate(new Date(), 'YYYY-MM-DD')

/** 金额展示：固定两位小数 */
export const formatAmount = (amount: number): string => (Number(amount) || 0).toFixed(2)

const applyHeaderStyle = (row: ExcelJS.Row): void => {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF409EFF' } }
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
  })
}

const applySubtotalStyle = (row: ExcelJS.Row): void => {
  row.eachCell((cell) => {
    cell.font = { bold: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F7FA' } }
  })
}

/**
 * 生成每日收单 Excel：
 * 明细行与订单列表字段含义一致，每个团队后附团队小计、每个渠道经理后附经理小计，
 * 末尾为当日总计，可直接存档核对。
 */
export async function buildDailyOrdersWorkbook(result: DailyOrderResult): Promise<ExcelJS.Workbook> {
  const exceljsModule = await import('exceljs')
  const workbook = new exceljsModule.Workbook()
  const worksheet = workbook.addWorksheet('每日收单')

  // 存档说明：明确统计口径，避免日后核对时产生歧义
  const titleRow = worksheet.addRow([`每日收单 ${result.date}`])
  worksheet.mergeCells('A1:L1')
  titleRow.font = { bold: true, size: 14 }

  const noteRow = worksheet.addRow([
    `统计口径：${result.timeFieldLabel}（${result.timeField}，北京时间自然日）；已排除已删除、已合并去重记录；驳回单金额按 0 计。`,
  ])
  worksheet.mergeCells('A2:L2')
  noteRow.font = { size: 10, color: { argb: 'FF909399' } }

  const headerRow = worksheet.addRow(DAILY_ORDER_EXPORT_HEADERS)
  applyHeaderStyle(headerRow)

  for (const group of result.groups) {
    for (const team of group.teams) {
      for (const order of team.orders) {
        worksheet.addRow([
          result.date,
          group.managerName,
          team.teamName,
          formatTime(order.createdAt, '--'),
          order.productName || '-',
          order.optionLabel || '',
          order.userName || '-',
          maskPhone(order.userPhone),
          displayProductPrice(order),
          statusText(order.status),
          auditResultText(order),
          order.settledAt ? formatTime(order.settledAt, '--') : '--',
        ])
      }

      const teamSubtotal = worksheet.addRow([
        '',
        group.managerName,
        team.teamName,
        '',
        `团队小计（${team.orderCount} 单）`,
        '',
        '',
        '',
        team.amount,
        '',
        '',
        '',
      ])
      applySubtotalStyle(teamSubtotal)
    }

    const managerSubtotal = worksheet.addRow([
      '',
      group.managerName,
      '',
      '',
      `渠道经理小计（${group.orderCount} 单）`,
      '',
      '',
      '',
      group.amount,
      '',
      '',
      '',
    ])
    applySubtotalStyle(managerSubtotal)
  }

  const totalRow = worksheet.addRow([
    '',
    '',
    '',
    '',
    `当日总计（${result.total.orderCount} 单）`,
    '',
    '',
    '',
    result.total.amount,
    '',
    '',
    '',
  ])
  applySubtotalStyle(totalRow)

  const widths = [12, 16, 20, 18, 28, 12, 12, 14, 12, 10, 16, 18]
  widths.forEach((width, index) => {
    worksheet.getColumn(index + 1).width = width
  })

  return workbook
}

/** 生成并下载 Excel，文件名带查询日期 */
export async function downloadDailyOrdersExcel(result: DailyOrderResult): Promise<void> {
  const workbook = await buildDailyOrdersWorkbook(result)
  await downloadWorkbook(workbook, `每日收单_${result.date}.xlsx`)
}
