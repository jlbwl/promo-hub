/**
 * 佣金信息导出：严格按当前生效的检索条件（结算状态、做单日期、交单状态、关键字）
 * 拉取全量匹配记录并生成 Excel。
 *
 * 复用交单中心已使用的导出能力（utils/exportExcel 的分页拉取 / 工作簿骨架 / 下载），
 * 列表参数与页面共用 query.buildCommissionListParams，保证条件、排序完全一致：
 * 默认按做单时间倒序，不做二次排序；金额、状态文案与 RecordList 卡片同源。
 */
import type ExcelJS from 'exceljs'
import type { Order } from '@promo/shared/types'
import { get } from '@promo/shared/utils/request'
import { formatDate, formatTime, maskPhone } from '@promo/shared/utils/helpers'
import {
  EXPORT_MAX_RECORDS,
  buildExportWorkbook,
  fetchAllPagedRecords,
  saveExportWorkbook,
} from '../../utils/exportExcel'
import {
  buildCommissionListParams,
  describeCommissionFilters,
  exportReceivedText,
  exportSubmittedText,
  formatDateRange,
  sanitizeFilePart,
  statusOptionLabel,
  submittedOptionLabel,
  type CommissionFilters,
} from './query'
import { formatPrepayRatio, statusLabel } from './utils'

export interface CommissionExportResult {
  count: number
  fileName: string
}

/** 循环拉取当前检索条件下的全部记录（不是当前页） */
export async function fetchAllFilteredCommissionOrders(
  filters: CommissionFilters
): Promise<Order[]> {
  return fetchAllPagedRecords(
    async (page, pageSize) => {
      const res = await get<{ list: Order[]; total: number }>(
        '/orders',
        buildCommissionListParams(filters, page, pageSize)
      )
      return { list: res.data?.list || [], total: res.data?.total || 0 }
    },
    `导出数据量超过 ${EXPORT_MAX_RECORDS} 条，请按做单日期缩小范围后再试`
  )
}

/** 预付摘要：只有已打款/待打款才展示金额，与卡片口径一致 */
function prepayExportInfo(order: Order): { amount: number | ''; status: string } {
  const prepay = order.commission?.prepay
  if (!prepay || (prepay.status !== 'paid' && prepay.status !== 'pending')) {
    return { amount: '', status: '' }
  }
  return {
    amount: (Number(prepay.amountCents) || 0) / 100,
    status: prepay.status === 'pending' ? '预付待打款' : '已预付',
  }
}

/** 表头与 RecordList 卡片字段、文案保持一致；金额列保留两位小数便于二次统计 */
export async function buildCommissionWorkbook(
  filters: CommissionFilters,
  orders: Order[],
  exportedAt: Date = new Date()
): Promise<ExcelJS.Workbook> {
  const headers = [
    '序号',
    '订单编号',
    '产品名称',
    '规格/选项',
    '结算状态',
    '交单状态',
    '收单状态',
    '客户名称',
    '客户手机号',
    '金额(元)',
    '预付比例',
    '预付金额(元)',
    '预付状态',
    '做单时间',
    '交单时间',
    '备注',
    '驳回原因',
  ]

  return buildExportWorkbook({
    sheetName: '佣金信息',
    title: `佣金信息 · ${describeCommissionFilters(filters)}`,
    metaText: `导出时间：${formatDate(exportedAt, 'YYYY-MM-DD HH:mm:ss')}  |  共 ${orders.length} 条记录`,
    headers,
    rows: orders.map((order, index) => {
      const prepay = prepayExportInfo(order)
      return [
        index + 1,
        order.id,
        order.productName || '',
        order.optionLabel || '',
        statusLabel(order.status),
        exportSubmittedText(order),
        exportReceivedText(order),
        order.userName || '',
        order.userPhone ? maskPhone(order.userPhone) : '',
        Number(order.productPrice) || 0,
        formatPrepayRatio(order.commission?.prepayRatio),
        prepay.amount,
        prepay.status,
        formatTime(order.createdAt),
        formatTime(order.submittedAt) || '交单时间未知',
        order.remark || '',
        order.rejectReason || '',
      ]
    }),
    columnWidths: [6, 24, 24, 14, 10, 9, 9, 14, 14, 12, 10, 12, 12, 20, 20, 24, 20],
    moneyColumns: [10, 12],
  })
}

/** 导出文件名：包含筛选范围，便于区分多次导出 */
function buildFileName(filters: CommissionFilters, exportedAt: Date): string {
  const scope = [
    filters.status === 'all' ? '全部结算状态' : statusOptionLabel(filters.status),
    formatDateRange(filters.createdStartDate, filters.createdEndDate) || '全部日期',
    filters.submitted === 'all' ? '全部交单状态' : submittedOptionLabel(filters.submitted),
  ].join('_')
  return `佣金信息_${sanitizeFilePart(scope)}_${formatDate(exportedAt, 'YYYY-MM-DD_HHmmss')}.xlsx`
}

/** 拉全量 → 生成 xlsx → 触发下载；无数据时返回 count=0，由调用方提示 */
export async function exportCommissionOrders(
  filters: CommissionFilters,
  exportedAt: Date = new Date()
): Promise<CommissionExportResult> {
  const orders = await fetchAllFilteredCommissionOrders(filters)
  if (orders.length === 0) {
    return { count: 0, fileName: '' }
  }

  const workbook = await buildCommissionWorkbook(filters, orders, exportedAt)
  const fileName = buildFileName(filters, exportedAt)
  await saveExportWorkbook(workbook, fileName)
  return { count: orders.length, fileName }
}
