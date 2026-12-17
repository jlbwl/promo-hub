/**
 * 交单中心导出：把当前页签 + 交单日期筛选下的全部匹配记录导出为 Excel。
 *
 * 列表接口是分页的（pageSize 上限 100），这里按页循环拉取直到覆盖 total，
 * 再按订单 id 去重，避免导出期间数据变动造成重复行；不修改服务端接口。
 * 分页拉取、工作簿骨架与下载统一复用 utils/exportExcel，佣金信息导出共用同一实现。
 */
import type ExcelJS from 'exceljs'
import type { Order } from '@promo/shared/types'
import { get } from '@promo/shared/utils/request'
import { formatDate, formatTime, maskPhone } from '@promo/shared/utils/helpers'
import {
  EXPORT_MAX_RECORDS,
  fetchAllPagedRecords,
  buildExportWorkbook,
  saveExportWorkbook,
} from '../../utils/exportExcel'
import { statusLabel } from '../commission/utils'

export type SubmissionExportTab = 'pendingReceipt' | 'received'

export interface SubmissionExportResult {
  count: number
  fileName: string
}

const tabLabelOf = (tab: SubmissionExportTab): string =>
  tab === 'pendingReceipt' ? '待收单' : '已收单'

/** 列表与导出共用同一套筛选参数，保证导出范围与页面当前筛选一致 */
export function buildSubmissionListParams(
  tab: SubmissionExportTab,
  submittedDate: string,
  page: number,
  pageSize: number,
  keyword = ''
): Record<string, string | number> {
  const params: Record<string, string | number> = { page, pageSize }
  if (tab === 'pendingReceipt') {
    params.submitted = 1
    params.received = 0
  } else {
    params.received = 1
    // 已收单的展示与导出都按收单时间倒序，与按天折叠的归日口径一致，
    // 避免同一页内收单时间来回跳（页面上按天分组，导出顺序也跟随该排序）
    params.orderBy = 'receivedAt'
  }
  if (submittedDate) {
    // 待收单按交单时间归日；已收单按收单时间归日，与日历角标同一口径
    if (tab === 'pendingReceipt') {
      params.submittedStartDate = submittedDate
      params.submittedEndDate = submittedDate
    } else {
      params.receivedStartDate = submittedDate
      params.receivedEndDate = submittedDate
    }
  }
  // 模糊搜索仅对已收单开放，服务端按姓名/手机号/产品/订单号匹配
  const trimmed = keyword.trim()
  if (tab === 'received' && trimmed) {
    params.keyword = trimmed
  }
  return params
}

/** 循环拉取当前筛选下的全部记录（不只是当前页） */
export async function fetchAllFilteredOrders(
  tab: SubmissionExportTab,
  submittedDate: string,
  keyword = ''
): Promise<Order[]> {
  return fetchAllPagedRecords(async (page, pageSize) => {
    const res = await get<{ list: Order[]; total: number }>(
      '/orders',
      buildSubmissionListParams(tab, submittedDate, page, pageSize, keyword)
    )
    return { list: res.data?.list || [], total: res.data?.total || 0 }
  }, `导出数据量超过 ${EXPORT_MAX_RECORDS} 条，请按日期缩小范围后再试`)
}

/** 生成与页面字段一致的工作簿；金额列用数值并保留两位小数，便于备份后二次统计 */
export async function buildSubmissionWorkbook(
  tab: SubmissionExportTab,
  orders: Order[],
  submittedDate: string,
  exportedAt: Date = new Date()
): Promise<ExcelJS.Workbook> {
  const headers = [
    '序号',
    '订单编号',
    '产品名称',
    '规格/选项',
    '订单状态',
    '客户名称',
    '客户手机号',
    '金额(元)',
    '做单时间',
    '交单时间',
    '收单时间',
  ]

  return buildExportWorkbook({
    sheetName: tabLabelOf(tab),
    title: `交单中心 · ${tabLabelOf(tab)} · ${submittedDate || '全部日期'}`,
    metaText: `导出时间：${formatDate(exportedAt, 'YYYY-MM-DD HH:mm:ss')}  |  共 ${orders.length} 条记录`,
    headers,
    rows: orders.map((order, index) => [
      index + 1,
      order.id,
      order.productName || '',
      order.optionLabel || '',
      statusLabel(order.status),
      order.userName || '',
      order.userPhone ? maskPhone(order.userPhone) : '',
      Number(order.productPrice) || 0,
      formatTime(order.createdAt),
      formatTime(order.submittedAt) || '交单时间未知',
      order.receivedAt ? formatTime(order.receivedAt) : '',
    ]),
    columnWidths: [6, 24, 24, 14, 10, 14, 14, 12, 20, 20, 20],
    moneyColumns: [8],
  })
}

/** 拉全量 → 生成 xlsx → 触发下载；无数据时返回 count=0，由调用方提示 */
export async function exportSubmissionOrders(
  tab: SubmissionExportTab,
  submittedDate: string,
  exportedAt: Date = new Date(),
  keyword = ''
): Promise<SubmissionExportResult> {
  const orders = await fetchAllFilteredOrders(tab, submittedDate, keyword)
  if (orders.length === 0) {
    return { count: 0, fileName: '' }
  }

  const workbook = await buildSubmissionWorkbook(tab, orders, submittedDate, exportedAt)
  const fileName = `交单中心_${tabLabelOf(tab)}_${submittedDate || '全部日期'}_${formatDate(
    exportedAt,
    'YYYY-MM-DD_HHmmss'
  )}.xlsx`
  await saveExportWorkbook(workbook, fileName)
  return { count: orders.length, fileName }
}
