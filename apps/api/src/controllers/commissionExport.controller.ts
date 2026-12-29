import type { Request, Response } from 'express'
import { formatDate, getErrorMessage, maskPhone, orderStatusText } from '@promo/shared'
import type { OrderCommissionSummary, OrderCommissionStage } from '@promo/shared'
import { readManagers, readOrderReceiptsByOrderIds, readOrdersForExport } from '../data/index.js'
import { commissionSettlementService } from '../services/index.js'
import logger from '../utils/logger.js'
import { sendError } from '../utils/response.js'
import { parseKeywordQuery, parseOrderStatusQuery, parseYmdQuery } from '../utils/orderQueryParams.js'
import { toCsvLine, UTF8_BOM } from '../utils/csv.js'
import type { OrderRow } from '../data-memory.js'

/** 每批读取条数：与列表上限一致，逐批写出，避免全表载入内存 */
const EXPORT_PAGE_SIZE = 200
/** 单次导出硬上限：防止超大结果集长时间占用连接 */
const MAX_EXPORT_ROWS = 200000

/** 只接受非空字符串查询参数，其余形态一律忽略 */
const optionalQuery = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const CSV_HEADER = [
  '订单ID',
  '归属用户ID',
  '产品名称',
  '规格',
  '资金账号',
  '备注',
  '渠道名称',
  '团队名称',
  '客户姓名',
  '手机号',
  '推广费(元)',
  '渠道价(元)',
  '订单状态',
  '已收单',
  '预付金额(元)',
  '预付状态',
  '尾款金额(元)',
  '尾款状态',
  '佣金合计(元)',
  '审核结果',
  '驳回理由',
  '做单时间',
  '审核时间',
  '完成时间',
  '发放时间',
]

const STAGE_STATUS_LABELS: Record<string, string> = {
  pending: '待打款',
  paid: '已打款',
  canceled: '已取消',
  reversed: '已冲正',
  offset: '已抵扣',
}

const timeText = (value?: string | Date | null): string =>
  value ? formatDate(value, 'YYYY-MM-DD HH:mm') : '--'

const yuanText = (value?: number | null): string => (Number(value) || 0).toFixed(2)

/** 分金额转元：服务端佣金金额以整数分存储 */
const centsText = (stage: OrderCommissionStage | null): string =>
  stage ? (Number(stage.amountCents) / 100).toFixed(2) : ''

const stageText = (stage: OrderCommissionStage | null): string =>
  stage ? STAGE_STATUS_LABELS[stage.status] || stage.status : ''

/** 审核结果：与页面口径一致，通过显示「合格」，驳回显示原因，待审核为占位 */
const auditResultText = (order: OrderRow): string => {
  if (order.status === 'rejected') return order.rejectReason || '--'
  if (order.status === 'pending') return '--'
  return '合格'
}

/** 单行 CSV：金额口径与列表一致（驳回单推广费按 0），手机号脱敏后落盘 */
function buildCsvRow(
  order: OrderRow & { userTeamName?: string | null },
  managerName: string,
  received: boolean,
  commission?: OrderCommissionSummary
): unknown[] {
  const prepay = commission?.prepay ?? null
  const tail = commission?.tail ?? null
  const totalCents = (Number(prepay?.amountCents) || 0) + (Number(tail?.amountCents) || 0)

  return [
    order.id,
    order.userId || '',
    order.productName || '',
    order.optionLabel || '',
    order.fundAccount || '',
    order.remark || '',
    managerName,
    order.teamName || order.userTeamName || '',
    order.userName || '',
    maskPhone(order.userPhone),
    order.status === 'rejected' ? '0.00' : yuanText(order.productPrice),
    // 渠道价：经理→平台结算基数；历史订单没有渠道价时留空，表示「按推广费结算、无差价」
    order.status === 'rejected' || order.channelPrice === null || order.channelPrice === undefined
      ? ''
      : yuanText(order.channelPrice),
    orderStatusText(order.status),
    received ? '是' : '否',
    centsText(prepay),
    stageText(prepay),
    centsText(tail),
    stageText(tail),
    (totalCents / 100).toFixed(2),
    auditResultText(order),
    order.rejectReason || '--',
    timeText(order.createdAt),
    timeText(order.reviewedAt),
    timeText(order.completedAt),
    timeText(order.settledAt),
  ]
}

/**
 * 一键导出佣金数据（服务端流式 CSV）。
 * 导出范围与页面列表完全一致：按当前筛选条件（经理/团队/状态/关键词/审核日期）生成，
 * 分页不影响导出范围（不受 page/pageSize 影响，导出筛选结果的全部页）。
 * keyset 游标逐批读取并即时写出，不把全表读入内存；导出为只读查询，不写操作日志。
 */
export const exportCommissionOrders = async (req: Request, res: Response): Promise<void> => {
  // 与 GET /orders 同一套参数收敛规则，保证「列表看到的」与「导出的」是同一批数据
  const filters = {
    managerId: optionalQuery(req.query.managerId),
    teamName: optionalQuery(req.query.teamName),
    status: parseOrderStatusQuery(req.query.status),
    keyword: parseKeywordQuery(req.query.keyword),
    reviewedStartDate: parseYmdQuery(req.query.reviewedStartDate),
    reviewedEndDate: parseYmdQuery(req.query.reviewedEndDate),
  }

  let managers: Awaited<ReturnType<typeof readManagers>>
  try {
    managers = await readManagers()
  } catch (error) {
    // 尚未发送响应头，可安全返回 JSON 错误
    logger.error('[导出佣金数据] 读取渠道列表失败:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '导出失败'), 500)
    return
  }

  const managerNames = new Map(managers.map((manager) => [
    manager.id,
    manager.teamName || manager.name || manager.username || '',
  ]))

  const filename = `commission-orders-${formatDate(new Date(), 'YYYYMMDDHHmmss')}.csv`
  res.status(200)
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.setHeader('Cache-Control', 'no-store')
  res.write(UTF8_BOM)
  res.write(toCsvLine(CSV_HEADER))

  let cursor: { createdAt: string | Date; id: string } | undefined
  let written = 0

  try {
    while (written < MAX_EXPORT_ROWS) {
      const rows = await readOrdersForExport(cursor, EXPORT_PAGE_SIZE, filters)
      if (rows.length === 0) break

      const ids = rows.map((order) => order.id)
      // 已收单标记与佣金阶段摘要按批补齐，与列表展示口径一致
      const [receipts, summaries] = await Promise.all([
        readOrderReceiptsByOrderIds(ids),
        commissionSettlementService.getOrderSummaries(ids),
      ])

      for (const order of rows) {
        if (written >= MAX_EXPORT_ROWS) break
        res.write(toCsvLine(buildCsvRow(
          order,
          managerNames.get(order.managerId) || '',
          receipts.has(order.id),
          summaries.get(order.id)
        )))
        written += 1
      }

      const last = rows[rows.length - 1]
      cursor = { createdAt: last.createdAt, id: last.id }
      if (rows.length < EXPORT_PAGE_SIZE) break
    }

    if (written >= MAX_EXPORT_ROWS) {
      logger.warn('[导出佣金数据] 达到单次导出上限:', { limit: MAX_EXPORT_ROWS })
      // 文件末尾追加显式标记，避免把截断的 CSV 当作完整备份
      res.write('#导出达到单次上限，数据不完整\n')
    }
  } catch (error) {
    // 响应头已发出，无法再改写为 JSON 错误；保留已导出的部分并记录日志
    logger.error('[导出佣金数据] 分页读取失败，导出中止:', {
      error: getErrorMessage(error),
      written,
    })
    // 在文件末尾追加显式中断标记，避免把截断的 CSV 当作完整备份
    try {
      res.write('#导出中断，数据不完整\n')
    } catch {
      // 连接已断开时忽略写入异常
    }
  } finally {
    res.end()
  }
}
