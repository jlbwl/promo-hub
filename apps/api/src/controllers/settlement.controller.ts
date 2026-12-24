import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Request, Response } from 'express'
import { AppError, getErrorMessage, throwNotFound } from '@promo/shared'
import { sendSuccess, sendError, sendServerError } from '../utils/response.js'
import { MAX_PAGE, MAX_PAGE_SIZE } from '../utils/pagination.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { resolveSettlementVoucherPath } from '../utils/settlementVoucherStorage.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import { settlementService, type SettlementOperator } from '../services/SettlementService.js'
import logger from '../utils/logger.js'

function currentOperator(req: Request): SettlementOperator {
  const user = req.user
  if (!user?.id) {
    throw new AppError('未登录或会话已过期', 401, 401)
  }
  return { id: user.id, role: user.role, name: user.nickname || '' }
}

function sendSettlementError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof AppError) {
    sendError(res, error.message, error.code, error.statusCode, error.details ?? null)
    return
  }
  sendServerError(res, error, fallback)
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function pathParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] || '' : value
}

async function sha256File(filePath: string): Promise<string> {
  const buffer = await readFile(filePath)
  return createHash('sha256').update(buffer).digest('hex')
}

async function removeFileQuietly(filePath: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch {
    // 清理失败不影响主流程
  }
}

/** 可入批订单 */
export const getSettlementCandidates = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.getCandidates(
      {
        managerId: optionalString(req.query.managerId),
        keyword: optionalString(req.query.keyword),
        page: parsePositiveInt(req.query.page, 1, MAX_PAGE),
        pageSize: parsePositiveInt(req.query.pageSize, 50, MAX_PAGE_SIZE),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询可入批订单失败')
  }
}

/** 创建结算批次（必须带 Idempotency-Key） */
export const createSettlementBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as { orderIds?: unknown; remark?: unknown; idempotencyKey?: unknown }
    const headerKey = req.header('Idempotency-Key') || ''
    const orderIds = Array.isArray(body.orderIds) ? body.orderIds.map((id) => String(id)) : []
    const result = await settlementService.createBatch(
      {
        orderIds,
        remark: optionalString(body.remark),
        idempotencyKey: headerKey || optionalString(body.idempotencyKey) || '',
      },
      currentOperator(req)
    )
    const batch = result.batch as { id?: string; batchNo?: string; managerNameSnapshot?: string }
    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'settlement',
      targetId: batch?.id || '',
      targetName: batch?.batchNo || '结算批次',
      detail: `创建结算批次，经理：${batch?.managerNameSnapshot || '-'}`,
    })
    sendSuccess(res, result, result.replayed ? '批次已存在（幂等重放）' : '批次创建成功')
  } catch (error) {
    sendSettlementError(res, error, '创建结算批次失败')
  }
}

/** 批次列表 */
export const listSettlementBatches = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.listBatches(
      {
        managerId: optionalString(req.query.managerId),
        status: optionalString(req.query.status),
        keyword: optionalString(req.query.keyword),
        startDate: optionalString(req.query.startDate),
        endDate: optionalString(req.query.endDate),
        page: parsePositiveInt(req.query.page, 1, MAX_PAGE),
        pageSize: parsePositiveInt(req.query.pageSize, 20, MAX_PAGE_SIZE),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询结算批次失败')
  }
}

/** 平台应付聚合：预付/尾款已打款虚拟批次（只读） */
export const listCommissionPaidBatches = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.listCommissionPaidBatches(
      {
        managerId: optionalString(req.query.managerId),
        stage: optionalString(req.query.stage),
        keyword: optionalString(req.query.keyword),
        startDate: optionalString(req.query.startDate),
        endDate: optionalString(req.query.endDate),
        page: parsePositiveInt(req.query.page, 1, MAX_PAGE),
        pageSize: parsePositiveInt(req.query.pageSize, 20, MAX_PAGE_SIZE),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队结算批次失败')
  }
}

/** 虚拟批次明细 */
export const listCommissionPaidBatchItems = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.listCommissionPaidBatchItems(
      {
        payDate: String(req.query.payDate || ''),
        settleStage: String(req.query.settleStage || ''),
        managerId: String(req.query.managerId || ''),
        teamName: String(req.query.teamName || ''),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队结算明细失败')
  }
}

/** 导出虚拟批次明细 */
export const exportCommissionPaidBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const operator = currentOperator(req)
    const payDate = String(req.query.payDate || '')
    const settleStage = String(req.query.settleStage || '')
    const csv = await settlementService.exportCommissionPaidBatchCsv(
      {
        payDate,
        settleStage,
        managerId: String(req.query.managerId || ''),
        teamName: String(req.query.teamName || ''),
      },
      operator
    )
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="commission-paid-${settleStage}-${payDate}.csv"`
    )
    res.send(csv)
  } catch (error) {
    sendSettlementError(res, error, '导出团队结算明细失败')
  }
}

/** 批次详情（含明细与凭证） */
export const getSettlementBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.getBatchDetail(pathParam(req.params.id), currentOperator(req))
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询结算批次详情失败')
  }
}

/** 登记录入「经理已付平台」 */
export const registerSettlementFunding = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, unknown>
    const result = await settlementService.registerFunding(
      pathParam(req.params.id),
      {
        amount: body.amount as string | number | undefined,
        amountCents: body.amountCents as number | undefined,
        fundingAccount: String(body.fundingAccount || ''),
        fundingVoucherNo: optionalString(body.fundingVoucherNo),
        voucherId: optionalString(body.voucherId),
      },
      currentOperator(req)
    )
    const batch = result.batch as { batchNo?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: batch?.batchNo || '结算批次',
      detail: '登记经理付款到平台',
    })
    sendSuccess(res, result, '付款登记成功，待平台复核')
  } catch (error) {
    sendSettlementError(res, error, '登记付款失败')
  }
}

/** 平台复核收款（仅管理员） */
export const reviewSettlementFunding = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as { action?: unknown; remark?: unknown }
    const action = body.action === 'reject' ? 'reject' : 'approve'
    const result = await settlementService.reviewFunding(
      pathParam(req.params.id),
      action,
      String(body.remark || ''),
      currentOperator(req)
    )
    const batch = result.batch as { batchNo?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: batch?.batchNo || '结算批次',
      detail: action === 'approve' ? '复核确认收到经理款项' : '复核驳回经理付款',
    })
    sendSuccess(res, result, action === 'approve' ? '已确认收款' : '已驳回')
  } catch (error) {
    sendSettlementError(res, error, '复核付款失败')
  }
}

/** 经理撤销批次：仅本经理创建、未登记付款且未复核通过的批次 */
export const cancelSettlementBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as { reason?: unknown }
    const result = await settlementService.cancelBatch(
      pathParam(req.params.id),
      String(body.reason || ''),
      currentOperator(req)
    )
    const batch = result.batch as { batchNo?: string; cancelReason?: string }
    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: batch?.batchNo || '结算批次',
      reason: batch?.cancelReason || '',
      detail: '经理撤销结算批次并释放订单',
    })
    sendSuccess(res, result, '批次已撤销，订单已释放')
  } catch (error) {
    sendSettlementError(res, error, '撤销批次失败')
  }
}

/** 登记「平台已付推广者」（支持部分打款） */
export const paySettlementItem = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, unknown>
    const result = await settlementService.payItem(
      pathParam(req.params.id),
      {
        amount: body.amount as string | number | undefined,
        amountCents: body.amountCents as number | undefined,
        paymentMethod: optionalString(body.paymentMethod),
        payoutVoucherNo: optionalString(body.payoutVoucherNo),
        paidAt: optionalString(body.paidAt),
        voucherId: optionalString(body.voucherId),
      },
      currentOperator(req)
    )
    const item = result.item as { orderId?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: `明细 ${item?.orderId || pathParam(req.params.id)}`,
      detail: '登记打款给推广者',
    })
    sendSuccess(res, result, '打款登记成功')
  } catch (error) {
    sendSettlementError(res, error, '登记打款失败')
  }
}

/** 确认到账（仅管理员），触发订单 settled */
export const confirmSettlementItem = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.confirmItem(pathParam(req.params.id), currentOperator(req))
    const item = result.item as { orderId?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: `明细 ${item?.orderId || pathParam(req.params.id)}`,
      detail: '确认推广者到账',
    })
    sendSuccess(res, result, '到账确认成功')
  } catch (error) {
    sendSettlementError(res, error, '确认到账失败')
  }
}

/** 明细列表 */
export const listSettlementItems = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.listItems(
      {
        batchId: optionalString(req.query.batchId),
        managerId: optionalString(req.query.managerId),
        status: optionalString(req.query.status),
        keyword: optionalString(req.query.keyword),
        startDate: optionalString(req.query.startDate),
        endDate: optionalString(req.query.endDate),
        page: parsePositiveInt(req.query.page, 1, MAX_PAGE),
        pageSize: parsePositiveInt(req.query.pageSize, 20, MAX_PAGE_SIZE),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询结算明细失败')
  }
}

/** 导出批次对账单（经理→平台） */
export const exportSettlementBatch = async (req: Request, res: Response): Promise<void> => {
  try {
    const operator = currentOperator(req)
    const csv = await settlementService.exportBatchCsv(pathParam(req.params.id), operator)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="settlement-batch.csv"')
    res.send(csv)
  } catch (error) {
    sendSettlementError(res, error, '导出批次对账单失败')
  }
}

/** 导出明细（平台→推广者） */
export const exportSettlementItems = async (req: Request, res: Response): Promise<void> => {
  try {
    const operator = currentOperator(req)
    const csv = await settlementService.exportItemsCsv(
      {
        batchId: optionalString(req.query.batchId),
        managerId: optionalString(req.query.managerId),
        status: optionalString(req.query.status),
        keyword: optionalString(req.query.keyword),
        startDate: optionalString(req.query.startDate),
        endDate: optionalString(req.query.endDate),
      },
      operator
    )
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="settlement-items.csv"')
    res.send(csv)
  } catch (error) {
    sendSettlementError(res, error, '导出结算明细失败')
  }
}

/** 团队尾款预览（仅管理员，只读，不落库） */
export const getTeamTailPreview = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.getTeamTailPreview(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队尾款预览失败')
  }
}

/** 导出团队尾款预览（仅管理员；不含渠道/经理/账号等内部信息） */
export const exportTeamTailPreview = async (req: Request, res: Response): Promise<void> => {
  try {
    const csv = await settlementService.exportTeamTailPreviewCsv(
      pathParam(req.params.id),
      currentOperator(req)
    )
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="team-tail-preview.csv"')
    res.send(csv)
  } catch (error) {
    sendSettlementError(res, error, '导出团队尾款预览失败')
  }
}

/** 历史批次补生成 dry-run（仅管理员；只读预览，不落库） */
export const getTeamTailBackfillPreview = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await settlementService.getTeamTailBackfillPreview(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队尾款补生成预览失败')
  }
}

/** 团队尾款只读体检（仅管理员；不写库，不自动回填已确认/已打款单据） */
export const getTeamTailCarryoverHealth = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await settlementService.getTeamTailCarryoverHealth(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队尾款挂账体检结果失败')
  }
}

/** 生成团队尾款 draft 快照（仅管理员；重复生成返回已有快照） */
export const generateTeamTailSettlements = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await settlementService.generateTeamTailSettlements(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '生成团队尾款结算快照失败')
  }
}

/** 批次下已生成的团队尾款快照（仅管理员） */
export const listTeamTailSettlements = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.listTeamTailSettlements(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队尾款结算快照失败')
  }
}

/** 团队尾款快照详情（仅管理员） */
export const getTeamTailSettlementDetail = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await settlementService.getTeamTailSettlementDetail(
      pathParam(req.params.id),
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询团队尾款结算详情失败')
  }
}

/** 重算 draft 快照（仅管理员；仅 draft 可重算，写重算日志） */
export const recalculateTeamTailSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = (req.body || {}) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    const result = await settlementService.recalculateTeamTailSettlement(
      pathParam(req.params.id),
      reason,
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '重算团队尾款结算快照失败')
  }
}

/** 确认团队尾款快照（仅管理员；确认后禁止重算） */
export const confirmTeamTailSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = (req.body || {}) as { remark?: unknown; carryoverMemo?: unknown }
    const result = await settlementService.confirmTeamTailSettlement(
      pathParam(req.params.id),
      {
        remark: optionalString(body.remark),
        carryoverMemo: optionalString(body.carryoverMemo),
      },
      currentOperator(req)
    )
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: result.settlement.settlementNo,
      detail: `确认团队尾款结算单，净额 ${(result.settlement.netAmountCents / 100).toFixed(2)} 元`,
    })
    sendSuccess(
      res,
      result,
      result.idempotent
        ? '结算单已确认'
        : result.closedAsNoPayment
          ? '净额为 0，已直接结案，无需打款'
          : '结算单已确认，快照已冻结'
    )
  } catch (error) {
    sendSettlementError(res, error, '确认团队尾款结算单失败')
  }
}

/** 登记团队尾款打款（仅管理员；金额必须等于快照净额） */
export const payTeamTailSettlement = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = (req.body || {}) as {
      amountCents?: unknown
      voucherId?: unknown
      voucherNo?: unknown
      remark?: unknown
    }
    const result = await settlementService.payTeamTailSettlement(
      pathParam(req.params.id),
      {
        amountCents: Number(body.amountCents),
        voucherId: optionalString(body.voucherId),
        voucherNo: optionalString(body.voucherNo),
        remark: optionalString(body.remark),
      },
      currentOperator(req)
    )
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: result.settlement.settlementNo,
      detail: result.alreadyPaid
        ? '团队尾款已打款，重复登记返回原状态'
        : `团队尾款打款 ${(result.settlement.paidAmountCents / 100).toFixed(2)} 元，回写尾款 ${result.paidOrderCount} 单`,
    })
    sendSuccess(
      res,
      result,
      result.alreadyPaid ? '该结算单已打款，无需重复登记' : '打款登记成功'
    )
  } catch (error) {
    sendSettlementError(res, error, '团队尾款打款登记失败')
  }
}

/** 已确认/无需打款的结算单退回 draft（仅管理员；必须填写原因并留痕） */
export const reopenTeamTailSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = (req.body || {}) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    const result = await settlementService.reopenTeamTailSettlement(
      pathParam(req.params.id),
      { reason },
      currentOperator(req)
    )
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: result.settlement.settlementNo,
      detail: `团队尾款结算单退回 draft，原因：${reason}`,
    })
    sendSuccess(res, result, '已退回 draft，可重新生成或重算')
  } catch (error) {
    sendSettlementError(res, error, '退回团队尾款结算单失败')
  }
}

/** 上传团队尾款打款凭证（复用 settlement_vouchers，私有目录） */
export const uploadTeamTailSettlementVoucher = async (
  req: Request,
  res: Response
): Promise<void> => {
  const file = req.file
  if (!file) {
    sendError(res, '请上传凭证文件（支持 JPG/PNG/WebP/PDF）', 400, 400, {
      reason: 'UNSUPPORTED_TYPE',
    })
    return
  }
  try {
    const fileHash = await sha256File(file.path)
    const result = await settlementService.uploadTeamTailSettlementVoucher(
      pathParam(req.params.id),
      {
        storageKey: basename(file.filename),
        fileName: decodeMultipartFileName(file.originalname),
        mime: file.mimetype,
        size: file.size,
        fileHash,
      },
      currentOperator(req)
    )
    if (result.reused) {
      await removeFileQuietly(file.path)
    }
    sendSuccess(res, result.voucher, result.reused ? '凭证已存在，返回已有记录' : '凭证上传成功')
  } catch (error) {
    await removeFileQuietly(file.path)
    sendSettlementError(res, error, '凭证上传失败')
  }
}

/** 解析批量提交的 id 列表（数组、JSON 字符串或逗号分隔） */
function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean)
  }
  if (typeof value !== 'string') return []
  const text = value.trim()
  if (!text) return []
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item || '').trim()).filter(Boolean)
      }
    } catch {
      return []
    }
  }
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 批量确认团队尾款结算单（仅管理员；逐单独立事务） */
export const batchConfirmTeamTailSettlements = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = req.body as { ids?: unknown; remark?: unknown; carryoverMemo?: unknown }
    const result = await settlementService.batchConfirmTeamTailSettlements(
      pathParam(req.params.id),
      {
        ids: parseStringArray(body.ids),
        remark: optionalString(body.remark),
        carryoverMemo: optionalString(body.carryoverMemo),
      },
      currentOperator(req)
    )
    const summary = (result.summary as Record<string, number>) || {}
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: '团队尾款批量确认',
      detail: `批量确认 ${summary.total || 0} 张：成功 ${(summary.confirmed || 0) + (summary.closed || 0)}、跳过 ${summary.skipped || 0}、失败 ${summary.failed || 0}`,
    })
    sendSuccess(res, result, '批量确认完成')
  } catch (error) {
    sendSettlementError(res, error, '批量确认团队尾款结算单失败')
  }
}

/** 批量打款团队尾款结算单（仅管理员；逐单独立事务） */
export const batchPayTeamTailSettlements = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = req.body as {
      items?: unknown
      sharedVoucher?: { voucherId?: unknown; voucherNo?: unknown }
      remark?: unknown
    }
    const items = Array.isArray(body.items)
      ? (body.items as Array<Record<string, unknown>>).map((item) => ({
          id: String(item?.id || '').trim(),
          amountCents: Number(item?.amountCents),
          voucherId: optionalString(item?.voucherId),
          voucherNo: optionalString(item?.voucherNo),
          remark: optionalString(item?.remark),
        }))
      : []
    const result = await settlementService.batchPayTeamTailSettlements(
      pathParam(req.params.id),
      {
        items,
        sharedVoucher: body.sharedVoucher
          ? {
              voucherId: optionalString(body.sharedVoucher.voucherId),
              voucherNo: optionalString(body.sharedVoucher.voucherNo),
            }
          : undefined,
        remark: optionalString(body.remark),
      },
      currentOperator(req)
    )
    const summary = (result.summary as Record<string, number>) || {}
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: '团队尾款批量打款',
      detail: `批量打款 ${summary.total || 0} 张：成功 ${summary.paid || 0}、已处理 ${summary.alreadyPaid || 0}、失败 ${summary.failed || 0}`,
    })
    sendSuccess(res, result, '批量打款完成')
  } catch (error) {
    sendSettlementError(res, error, '批量打款团队尾款结算单失败')
  }
}

/** 调整团队尾款结算单金额（仅 draft/confirmed） */
export const adjustTeamTailSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const body = req.body as { netAmountCents?: unknown; reason?: unknown }
    const result = await settlementService.adjustTeamTailSettlement(
      pathParam(req.params.id),
      {
        netAmountCents: Number(body.netAmountCents),
        reason: String(body.reason ?? ''),
      },
      currentOperator(req)
    )
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: result.settlement.id,
      targetName: result.settlement.settlementNo,
      detail: `调整净额：${(result.adjustment.beforeNetAmountCents / 100).toFixed(2)} → ${(result.adjustment.afterNetAmountCents / 100).toFixed(2)} 元，原因：${result.adjustment.reason}`,
    })
    sendSuccess(res, result, '调整成功，结算单已回到 draft，需重新确认')
  } catch (error) {
    sendSettlementError(res, error, '调整团队尾款结算单失败')
  }
}

/** 上传批量打款共用凭证（一次上传，为该批多张结算单各写一条记录） */
export const uploadTeamTailSharedVoucher = async (
  req: Request,
  res: Response
): Promise<void> => {
  const file = req.file
  if (!file) {
    sendError(res, '请上传凭证文件（支持 JPG/PNG/WebP/PDF）', 400, 400, {
      reason: 'UNSUPPORTED_TYPE',
    })
    return
  }
  try {
    const fileHash = await sha256File(file.path)
    const body = req.body as { ids?: unknown }
    const result = await settlementService.uploadTeamTailSharedVoucher(
      pathParam(req.params.id),
      parseStringArray(body.ids),
      {
        storageKey: basename(file.filename),
        fileName: decodeMultipartFileName(file.originalname),
        mime: file.mimetype,
        size: file.size,
        fileHash,
      },
      currentOperator(req)
    )
    if (result.insertedCount === 0) {
      await removeFileQuietly(file.path)
    }
    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: '团队尾款批量共用凭证',
      detail: `共用凭证上传：新增 ${result.insertedCount} 张、复用 ${result.items.length - result.insertedCount} 张`,
    })
    sendSuccess(
      res,
      result,
      result.insertedCount > 0 ? '共用凭证上传成功' : '凭证已存在，返回已有记录'
    )
  } catch (error) {
    await removeFileQuietly(file.path)
    sendSettlementError(res, error, '共用凭证上传失败')
  }
}

/** 导出批次团队尾款结算明细（仅管理员；订单级明细，可按 settlementId 限定单团队） */
export const exportTeamTailSettlements = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const csv = await settlementService.exportTeamTailSettlementsCsv(
      pathParam(req.params.id),
      currentOperator(req),
      { settlementId: optionalString(req.query.settlementId) }
    )
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="team-tail-settlements.csv"'
    )
    res.send(csv)
  } catch (error) {
    sendSettlementError(res, error, '导出团队尾款结算明细失败')
  }
}


/** 两段账汇总（仅管理员） */
export const getSettlementReconciliation = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settlementService.getReconciliation(
      {
        managerId: optionalString(req.query.managerId),
        startDate: optionalString(req.query.startDate),
        endDate: optionalString(req.query.endDate),
      },
      currentOperator(req)
    )
    sendSuccess(res, result)
  } catch (error) {
    sendSettlementError(res, error, '查询对账汇总失败')
  }
}

/** 上传凭证（私有目录，鉴权下载） */
export const uploadSettlementVoucher = async (req: Request, res: Response): Promise<void> => {
  const file = req.file
  if (!file) {
    sendError(res, '请上传凭证文件（支持 JPG/PNG/WebP/PDF）', 400, 400, {
      reason: 'UNSUPPORTED_TYPE',
    })
    return
  }
  try {
    const fileHash = await sha256File(file.path)
    const body = req.body as { scope?: unknown; itemId?: unknown }
    const result = await settlementService.uploadVoucher(
      pathParam(req.params.id),
      {
        scope: optionalString(body.scope),
        itemId: optionalString(body.itemId),
        storageKey: basename(file.filename),
        fileName: decodeMultipartFileName(file.originalname),
        mime: file.mimetype,
        size: file.size,
        fileHash,
      },
      currentOperator(req)
    )
    if (result.reused) {
      await removeFileQuietly(file.path)
    }
    sendSuccess(res, result.voucher, result.reused ? '凭证已存在，返回已有记录' : '凭证上传成功')
  } catch (error) {
    await removeFileQuietly(file.path)
    logger.warn('[settlement] 凭证上传失败', { error: getErrorMessage(error, 'upload failed') })
    sendSettlementError(res, error, '凭证上传失败')
  }
}

/** 鉴权下载凭证，不暴露存储路径 */
export const downloadSettlementVoucher = async (req: Request, res: Response): Promise<void> => {
  try {
    const voucher = await settlementService.getVoucherForDownload(
      pathParam(req.params.id),
      currentOperator(req)
    )
    const filePath = resolveSettlementVoucherPath(voucher.storageKey)
    if (!filePath || !existsSync(filePath)) {
      throwNotFound('凭证文件不存在')
    }
    res.setHeader('Content-Type', voucher.mime || 'application/octet-stream')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(voucher.fileName || 'voucher')}`
    )
    const stream = createReadStream(filePath)
    stream.on('error', (error) => {
      logger.error('[settlement] 凭证读取失败', { error: getErrorMessage(error, 'read failed') })
      if (!res.headersSent) {
        sendError(res, '凭证文件读取失败', 500)
      } else {
        res.end()
      }
    })
    stream.pipe(res)
  } catch (error) {
    sendSettlementError(res, error, '下载凭证失败')
  }
}
