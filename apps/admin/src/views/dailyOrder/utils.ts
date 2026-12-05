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
  formatCents,
  formatTime,
  maskPhone,
  statusText,
} from '../commission/utils'
import type { Order } from '@promo/shared/types'
import type { DailyOrderResult, DailyPrepayBatchPaidResult } from './types'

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
  '备注',
  '客户姓名',
  '手机号',
  '推广费(元)',
  '当天预付比例',
  '状态',
  '审核结果',
  '已交单',
  '已收单',
  '发放日期',
  '应发预付款(元)',
]

/** 导出范围：全部 / 仅已收单 */
export type DailyOrderExportScope = 'all' | 'received'

/** 导出排序视角：交单模式（渠道→团队）/ 预付模式（团队→渠道） */
export type DailyOrderExportMode = 'submit' | 'prepay'

/** 团队筛选：与页面「只看已收单 / 只看未收单 / 只看已交单 / 只看未交单」一致 */
export type DailyOrderTeamFilterValue = 'all' | 'received' | 'unreceived' | 'submitted' | 'unsubmitted'

/**
 * 页面与导出共用的团队筛选键：
 * - 交单模式按「渠道经理 + 团队」隔离
 * - 预付模式按团队聚合（同名团队跨渠道共用）
 */
export const dailyOrderFilterKey = (
  mode: DailyOrderExportMode,
  managerId: string,
  teamName: string
): string => (mode === 'prepay' ? `prepay:${teamName}` : `submit:${managerId || 'unassigned'}::${teamName}`)

export interface DailyOrderExportOptions {
  scope?: DailyOrderExportScope
  /** 排序视角，默认交单模式 */
  mode?: DailyOrderExportMode
  /** 页面当前团队筛选状态，键由 dailyOrderFilterKey 生成 */
  filters?: Record<string, DailyOrderTeamFilterValue>
  /** 人类可读的筛选说明，写入表头避免误读 */
  filterLabel?: string
  /** 导出时间，默认当前时间（测试可注入固定值） */
  exportedAt?: Date
}

/** 默认查询日期：北京时间今天 */
export const todayDate = (): string => formatDate(new Date(), 'YYYY-MM-DD')

/** 排序视角本地记忆键（仅管理端使用） */
export const DAILY_ORDER_MODE_STORAGE_KEY = 'admin_daily_order_mode'
/** 无记录时的默认排序视角：交单模式 */
export const DEFAULT_DAILY_ORDER_MODE: DailyOrderExportMode = 'submit'

const isDailyOrderMode = (value: unknown): value is DailyOrderExportMode =>
  value === 'submit' || value === 'prepay'

/**
 * 读取上次选择的排序视角。
 * 无记录、非法/历史脏数据、本地存储不可用（隐私模式等）一律回退默认，不抛错。
 */
export function readDailyOrderMode(): DailyOrderExportMode {
  try {
    const stored = localStorage.getItem(DAILY_ORDER_MODE_STORAGE_KEY)
    return isDailyOrderMode(stored) ? stored : DEFAULT_DAILY_ORDER_MODE
  } catch {
    return DEFAULT_DAILY_ORDER_MODE
  }
}

/** 记住排序视角；写入失败静默忽略，不影响页面交互 */
export function saveDailyOrderMode(mode: DailyOrderExportMode): void {
  try {
    localStorage.setItem(DAILY_ORDER_MODE_STORAGE_KEY, mode)
  } catch {
    // 忽略隐私模式、配额不足等写入异常
  }
}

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

/** 导出的二级分段：交单模式下是团队，预付模式下是渠道 */
interface ExportBlock {
  key: string
  managerName: string
  teamName: string
  orderCount: number
  amount: number
  prepayAmountCents: number
  orders: Order[]
  filterKey: string
}

/** 导出的一级分组：交单模式下是渠道经理，预付模式下是团队 */
interface ExportSection {
  key: string
  label: string
  orderCount: number
  amount: number
  prepayAmountCents: number
  /** 一级分组自身的筛选键（仅预付模式） */
  filterKey?: string
  blocks: ExportBlock[]
}

/**
 * 按当前排序视角重排导出的分组层级，不重新请求接口：
 * - submit：渠道经理 → 团队
 * - prepay：团队 → 渠道经理（同名团队跨渠道合并）
 */
const buildExportSections = (
  result: DailyOrderResult,
  mode: DailyOrderExportMode
): ExportSection[] => {
  if (mode === 'submit') {
    return result.groups.map((group) => ({
      key: `submit:${group.managerId || 'unassigned'}`,
      label: group.managerName,
      orderCount: group.orderCount,
      amount: group.amount,
      prepayAmountCents: group.prepayAmountCents,
      blocks: group.teams.map((team) => ({
        key: dailyOrderFilterKey('submit', group.managerId, team.teamName),
        managerName: group.managerName,
        teamName: team.teamName,
        orderCount: team.orderCount,
        amount: team.amount,
        prepayAmountCents: team.prepayAmountCents,
        orders: team.orders,
        filterKey: dailyOrderFilterKey('submit', group.managerId, team.teamName),
      })),
    }))
  }

  const sections = new Map<string, ExportSection>()
  result.groups.forEach((group) => {
    group.teams.forEach((team) => {
      const key = dailyOrderFilterKey('prepay', group.managerId, team.teamName)
      let section = sections.get(key)
      if (!section) {
        section = {
          key,
          label: team.teamName,
          orderCount: 0,
          amount: 0,
          prepayAmountCents: 0,
          filterKey: key,
          blocks: [],
        }
        sections.set(key, section)
      }
      section.orderCount += team.orderCount
      section.amount = roundAmount(section.amount + team.amount)
      section.prepayAmountCents += team.prepayAmountCents
      section.blocks.push({
        key: `${key}::${group.managerId || 'unassigned'}`,
        managerName: group.managerName,
        teamName: team.teamName,
        orderCount: team.orderCount,
        amount: team.amount,
        prepayAmountCents: team.prepayAmountCents,
        orders: team.orders,
        filterKey: key,
      })
    })
  })
  return [...sections.values()]
}

/** 与页面一致：只影响明细行，小计字段仍取聚合值 */
const filterExportOrders = (
  block: ExportBlock,
  filters: Record<string, DailyOrderTeamFilterValue>
): Order[] => {
  const filter = filters[block.filterKey] || 'all'
  if (filter === 'received') return block.orders.filter((order) => order.received)
  if (filter === 'unreceived') return block.orders.filter((order) => !order.received)
  if (filter === 'submitted') return block.orders.filter((order) => order.submitted)
  if (filter === 'unsubmitted') return block.orders.filter((order) => !order.submitted)
  return block.orders
}

/**
 * 生成每日收单 Excel：
 * 明细行与页面当前排序视角的分组层级一致，每个二级分段后附小计、每个一级分组后附小计，
 * 末尾为当日总计。小计中的应发预付款直接取接口聚合值，不受团队筛选影响。
 *
 * scope=received 时先按「已收单」过滤再生成（保持原有导出范围语义）。
 * mode 控制层级顺序；filters 控制明细行与页面筛选一致；均为前端重排，不新增接口。
 */
export async function buildDailyOrdersWorkbook(
  result: DailyOrderResult,
  options: DailyOrderExportOptions = {}
): Promise<ExcelJS.Workbook> {
  const scope = options.scope || 'all'
  const mode = options.mode || 'submit'
  const filters = options.filters || {}
  const exportedAt = options.exportedAt || new Date()
  const exportResult = scope === 'received' ? filterDailyOrderResultByReceived(result) : result
  const sections = buildExportSections(exportResult, mode)
  const hasTeamFilter = Object.values(filters).some((value) => value && value !== 'all')
  const subtotalHint =
    hasTeamFilter && scope === 'all' ? '（按全部订单统计）' : ''
  const modeLabel = mode === 'prepay' ? '预付模式' : '交单模式'
  const hierarchyLabel =
    mode === 'prepay' ? '团队 → 渠道经理' : '渠道经理 → 团队'

  const exceljsModule = await import('exceljs')
  const workbook = new exceljsModule.Workbook()
  const worksheet = workbook.addWorksheet('每日收单')

  const columnCount = DAILY_ORDER_EXPORT_HEADERS.length
  const lastColumn = String.fromCharCode(64 + columnCount)

  // 存档说明：明确统计口径与筛选口径，避免日后核对时产生歧义
  const titleRow = worksheet.addRow([`每日收单 ${exportResult.date} · ${modeLabel}`])
  worksheet.mergeCells(`A1:${lastColumn}1`)
  titleRow.font = { bold: true, size: 14 }

  const noteRow = worksheet.addRow([
    `分组层级：${hierarchyLabel}；统计口径：${exportResult.timeFieldLabel}（${exportResult.timeField}，北京时间自然日）；已排除已删除、已合并去重记录；驳回单金额按 0 计。`,
  ])
  worksheet.mergeCells(`A2:${lastColumn}2`)
  noteRow.font = { size: 10, color: { argb: 'FF909399' } }

  const scopeRow = worksheet.addRow([
    `导出范围：${scope === 'received' ? '仅已收单' : '全部记录'}；筛选：${
      options.filterLabel || '无'
    }${subtotalHint ? '；小计按全部订单统计，不受筛选影响' : ''}；导出时间：${formatDate(
      exportedAt,
      'YYYY-MM-DD HH:mm'
    )}。`,
  ])
  worksheet.mergeCells(`A3:${lastColumn}3`)
  scopeRow.font = { size: 10, color: { argb: 'FF909399' } }

  const headerRow = worksheet.addRow(DAILY_ORDER_EXPORT_HEADERS)
  applyHeaderStyle(headerRow)

  sections.forEach((section) => {
    section.blocks.forEach((block) => {
      const visibleOrders = filterExportOrders(block, filters)
      // 预付模式与页面一致：筛选后无匹配的渠道分段不展示；交单模式保留团队小计
      if (mode === 'prepay' && visibleOrders.length === 0) return

      visibleOrders.forEach((order) => {
        const ratio = prepayRatioView(order)
        worksheet.addRow([
          exportResult.date,
          block.managerName,
          block.teamName,
          formatTime(order.createdAt, '--'),
          order.productName || '-',
          order.optionLabel || '',
          order.remark || '',
          order.userName || '-',
          maskPhone(order.userPhone),
          displayProductPrice(order),
          ratio.hint ? `${ratio.text}（${ratio.hint}）` : ratio.text,
          statusText(order.status),
          auditResultText(order),
          order.submitted ? '已交单' : '',
          order.received ? '已收单' : '',
          order.settledAt ? formatTime(order.settledAt, '--') : '--',
          '',
        ])
      })

      const blockLabel = mode === 'prepay' ? '渠道小计' : '团队小计'
      const blockSubtotal = worksheet.addRow([
        '',
        block.managerName,
        block.teamName,
        '',
        `${blockLabel}（${block.orderCount} 单）${subtotalHint}`,
        '',
        '',
        '',
        '',
        block.amount,
        '',
        '',
        '',
        '',
        '',
        '',
        formatCents(block.prepayAmountCents),
      ])
      applySubtotalStyle(blockSubtotal)
    })

    const sectionLabel = mode === 'prepay' ? '团队小计' : '渠道经理小计'
    const sectionSubtotal = worksheet.addRow([
      '',
      mode === 'submit' ? section.label : '',
      mode === 'prepay' ? section.label : '',
      '',
      `${sectionLabel}（${section.orderCount} 单）${subtotalHint}`,
      '',
      '',
      '',
      '',
      section.amount,
      '',
      '',
      '',
      '',
      '',
      '',
      formatCents(section.prepayAmountCents),
    ])
    applySubtotalStyle(sectionSubtotal)
  })

  const totalRow = worksheet.addRow([
    '',
    '',
    '',
    '',
    `当日总计（${exportResult.total.orderCount} 单）${subtotalHint}`,
    '',
    '',
    '',
    '',
    exportResult.total.amount,
    '',
    '',
    '',
    '',
    '',
    formatCents(exportResult.total.prepayAmountCents),
  ])
  applySubtotalStyle(totalRow)

  const widths = [12, 16, 20, 18, 28, 12, 20, 12, 14, 12, 16, 10, 16, 10, 10, 18, 16]
  widths.forEach((width, index) => {
    worksheet.getColumn(index + 1).width = width
  })

  return workbook
}

/** 批量预付打款明细表头：只保留团队与订单信息，不含任何渠道维度 */
export const PREPAY_PAID_EXPORT_HEADERS = [
  '日期',
  '团队名称',
  '做单时间',
  '产品名称',
  '规格',
  '备注',
  '客户姓名',
  '手机号',
  '推广费(元)',
  '当天预付比例',
  '本次预付打款(元)',
  '打款时间',
]

export interface PrepayPaidExportOptions {
  date: string
  /** 团队名（未归属团队由调用方传入展示文案） */
  teamName: string
  /** 本次实际打款成功的明细，直接来自批量接口 */
  paid: DailyPrepayBatchPaidResult['paid']
  /** 页面已加载的当日订单，用于补齐产品/客户等订单信息 */
  orders: Order[]
  exportedAt?: Date
}

/**
 * 批量预付打款核对表：只包含本次实际打款成功的明细，
 * 被跳过的记录不进表；分组与列均不出现渠道名称、渠道经理等渠道维度。
 */
export async function buildPrepayPaidWorkbook(
  options: PrepayPaidExportOptions
): Promise<ExcelJS.Workbook> {
  const exportedAt = options.exportedAt || new Date()
  const teamLabel = options.teamName || '未归属团队'
  const ordersById = new Map(options.orders.map((order) => [order.id, order]))
  const rows = options.paid
    .map((item) => ({ ...item, order: ordersById.get(item.orderId) }))
    .sort((a, b) => {
      const left = a.order?.createdAt || ''
      const right = b.order?.createdAt || ''
      return left.localeCompare(right) || a.orderId.localeCompare(b.orderId)
    })

  const exceljsModule = await import('exceljs')
  const workbook = new exceljsModule.Workbook()
  const worksheet = workbook.addWorksheet('预付打款明细')

  const columnCount = PREPAY_PAID_EXPORT_HEADERS.length
  const lastColumn = String.fromCharCode(64 + columnCount)

  const titleRow = worksheet.addRow([`批量预付打款明细 ${options.date} · ${teamLabel}`])
  worksheet.mergeCells(`A1:${lastColumn}1`)
  titleRow.font = { bold: true, size: 14 }

  const noteRow = worksheet.addRow([
    `仅含本次实际打款成功的 ${rows.length} 笔；已打款、已作废、已冲正、已抵扣的记录不在此表。`,
  ])
  worksheet.mergeCells(`A2:${lastColumn}2`)
  noteRow.font = { size: 10, color: { argb: 'FF909399' } }

  const timeRow = worksheet.addRow([
    `导出时间：${formatDate(exportedAt, 'YYYY-MM-DD HH:mm')}。`,
  ])
  worksheet.mergeCells(`A3:${lastColumn}3`)
  timeRow.font = { size: 10, color: { argb: 'FF909399' } }

  const headerRow = worksheet.addRow(PREPAY_PAID_EXPORT_HEADERS)
  applyHeaderStyle(headerRow)

  let totalCents = 0
  rows.forEach((item) => {
    const order = item.order
    totalCents += Number(item.amountCents) || 0
    worksheet.addRow([
      options.date,
      order?.teamName || teamLabel,
      order ? formatTime(order.createdAt, '--') : '--',
      order?.productName || '-',
      order?.optionLabel || '',
      order?.remark || '',
      order?.userName || '-',
      order ? maskPhone(order.userPhone) : '-',
      order ? displayProductPrice(order) : '',
      order ? prepayRatioView(order).text : '',
      formatCents(item.amountCents),
      formatTime(item.paidAt, '--'),
    ])
  })

  const subtotalRow = worksheet.addRow([
    '',
    '',
    '',
    '',
    `合计（${rows.length} 笔）`,
    '',
    '',
    '',
    '',
    '',
    formatCents(totalCents),
    '',
  ])
  applySubtotalStyle(subtotalRow)

  const widths = [12, 20, 18, 28, 12, 20, 12, 14, 12, 16, 18, 18]
  widths.forEach((width, index) => {
    worksheet.getColumn(index + 1).width = width
  })

  return workbook
}

/** 生成并下载批量预付打款明细，文件名带日期与团队 */
export async function downloadPrepayPaidExcel(options: PrepayPaidExportOptions): Promise<void> {
  const workbook = await buildPrepayPaidWorkbook(options)
  const teamLabel = (options.teamName || '未归属团队').replace(/[\\/:*?"<>|]/g, '_')
  await downloadWorkbook(workbook, `批量预付打款_${options.date}_${teamLabel}.xlsx`)
}

/** 生成并下载 Excel，文件名带查询日期、排序视角与筛选口径 */
export async function downloadDailyOrdersExcel(
  result: DailyOrderResult,
  options: DailyOrderExportOptions = {}
): Promise<void> {
  const workbook = await buildDailyOrdersWorkbook(result, options)
  const modeLabel = options.mode === 'prepay' ? '预付模式' : '交单模式'
  const suffix = options.scope === 'received' ? '_仅已收单' : ''
  await downloadWorkbook(workbook, `每日收单_${result.date}_${modeLabel}${suffix}.xlsx`)
}
