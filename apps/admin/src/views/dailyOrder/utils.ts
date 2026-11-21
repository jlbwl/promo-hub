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
import type { Order } from '@promo/shared/types'
import type { DailyOrderResult } from './types'

export interface PrepayRatioView {
  /** 展示文案：30% / 33.33% / 未开启 */
  text: string
  /** 补充状态，解释该单为何未计入应发预付款；为空表示正常计入 */
  hint: string
  /** 是否开启预付 */
  enabled: boolean
}

/**
 * 当天预付比例展示：比例来自订单快照，不由前端推算。
 * - null / 0：未开启
 * - 未收单：比例可见，但尚未生成预付
 * - 已收单但预付不存在：未生成（如旧批次订单）
 * - 已收单但预付作废/冲正/抵扣：附状态提示，便于和应发合计核对
 */
export function prepayRatioView(order: Order): PrepayRatioView {
  const ratio = order.commission?.prepayRatio
  const value = Number(ratio)
  if (ratio === null || ratio === undefined || !Number.isFinite(value) || value <= 0) {
    return { text: '未开启', hint: '', enabled: false }
  }

  const text = `${value.toFixed(2).replace(/\.?0+$/, '')}%`
  const prepay = order.commission?.prepay
  if (!order.received) return { text, hint: '未收单', enabled: true }
  if (!prepay) return { text, hint: '未生成预付', enabled: true }

  if (prepay.status === 'canceled') return { text, hint: '已作废', enabled: true }
  if (prepay.status === 'reversed') return { text, hint: '已冲正', enabled: true }
  if (prepay.status === 'offset') return { text, hint: '已抵扣', enabled: true }
  return { text, hint: '', enabled: true }
}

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
  '已收单',
  '发放日期',
]

/** 导出范围：全部 / 仅已收单 */
export type DailyOrderExportScope = 'all' | 'received'

export interface DailyOrderExportOptions {
  scope?: DailyOrderExportScope
  /** 导出时间，默认当前时间（测试可注入固定值） */
  exportedAt?: Date
}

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

const roundAmount = (value: number): number => Math.round(value * 100) / 100

/**
 * 仅已收单：按标记过滤明细，并重算团队/经理/当日小计，
 * 保证导出的小计与总计与筛选后的数据一致（金额口径仍为驳回单按 0）。
 */
export function filterDailyOrderResultByReceived(result: DailyOrderResult): DailyOrderResult {
  const groups = result.groups
    .map((group) => {
      const teams = group.teams
        .map((team) => {
          const orders = team.orders.filter((order) => order.received)
          return {
            ...team,
            orders,
            orderCount: orders.length,
            amount: roundAmount(orders.reduce((sum, order) => sum + displayProductPrice(order), 0)),
            receivedCount: orders.length,
          }
        })
        .filter((team) => team.orderCount > 0)

      return {
        ...group,
        teams,
        orderCount: teams.reduce((sum, team) => sum + team.orderCount, 0),
        amount: roundAmount(teams.reduce((sum, team) => sum + team.amount, 0)),
        receivedCount: teams.reduce((sum, team) => sum + team.receivedCount, 0),
        // 预付金额由后端按「已收单且预付有效」聚合，这里只做分组求和，不重新按行累计
        prepayAmountCents: teams.reduce((sum, team) => sum + team.prepayAmountCents, 0),
      }
    })
    .filter((group) => group.orderCount > 0)

  return {
    ...result,
    groups,
    total: {
      orderCount: groups.reduce((sum, group) => sum + group.orderCount, 0),
      amount: roundAmount(groups.reduce((sum, group) => sum + group.amount, 0)),
      receivedCount: groups.reduce((sum, group) => sum + group.receivedCount, 0),
      prepayAmountCents: groups.reduce((sum, group) => sum + group.prepayAmountCents, 0),
    },
  }
}

/**
 * 生成每日收单 Excel：
 * 明细行与订单列表字段含义一致，每个团队后附团队小计、每个渠道经理后附经理小计，
 * 末尾为当日总计，可直接存档核对。
 *
 * scope=received 时先按「已收单」过滤再生成，小计/总计均基于过滤后的数据计算。
 */
export async function buildDailyOrdersWorkbook(
  result: DailyOrderResult,
  options: DailyOrderExportOptions = {}
): Promise<ExcelJS.Workbook> {
  const scope = options.scope || 'all'
  const exportedAt = options.exportedAt || new Date()
  const exportResult = scope === 'received' ? filterDailyOrderResultByReceived(result) : result

  const exceljsModule = await import('exceljs')
  const workbook = new exceljsModule.Workbook()
  const worksheet = workbook.addWorksheet('每日收单')

  // 存档说明：明确统计口径与筛选口径，避免日后核对时产生歧义
  const titleRow = worksheet.addRow([`每日收单 ${exportResult.date}`])
  worksheet.mergeCells('A1:M1')
  titleRow.font = { bold: true, size: 14 }

  const noteRow = worksheet.addRow([
    `统计口径：${exportResult.timeFieldLabel}（${exportResult.timeField}，北京时间自然日）；已排除已删除、已合并去重记录；驳回单金额按 0 计。`,
  ])
  worksheet.mergeCells('A2:M2')
  noteRow.font = { size: 10, color: { argb: 'FF909399' } }

  const scopeRow = worksheet.addRow([
    `导出范围：${scope === 'received' ? '仅已收单' : '全部记录'}；导出时间：${formatDate(
      exportedAt,
      'YYYY-MM-DD HH:mm'
    )}。`,
  ])
  worksheet.mergeCells('A3:M3')
  scopeRow.font = { size: 10, color: { argb: 'FF909399' } }

  const headerRow = worksheet.addRow(DAILY_ORDER_EXPORT_HEADERS)
  applyHeaderStyle(headerRow)

  for (const group of exportResult.groups) {
    for (const team of group.teams) {
      for (const order of team.orders) {
        worksheet.addRow([
          exportResult.date,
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
          order.received ? '已收单' : '',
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
      '',
    ])
    applySubtotalStyle(managerSubtotal)
  }

  const totalRow = worksheet.addRow([
    '',
    '',
    '',
    '',
    `当日总计（${exportResult.total.orderCount} 单）`,
    '',
    '',
    '',
    exportResult.total.amount,
    '',
    '',
    '',
    '',
  ])
  applySubtotalStyle(totalRow)

  const widths = [12, 16, 20, 18, 28, 12, 12, 14, 12, 10, 16, 10, 18]
  widths.forEach((width, index) => {
    worksheet.getColumn(index + 1).width = width
  })

  return workbook
}

/** 生成并下载 Excel，文件名带查询日期；仅已收单时在文件名标注 */
export async function downloadDailyOrdersExcel(
  result: DailyOrderResult,
  options: DailyOrderExportOptions = {}
): Promise<void> {
  const workbook = await buildDailyOrdersWorkbook(result, options)
  const suffix = options.scope === 'received' ? '_仅已收单' : ''
  await downloadWorkbook(workbook, `每日收单_${result.date}${suffix}.xlsx`)
}
