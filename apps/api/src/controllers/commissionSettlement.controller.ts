/**
 * 佣金核销（管理端）
 *
 * 管理员按预付/尾款流水逐笔标记已打款，可选上传打款凭证；
 * 预付流水支持在未打款、订单未确认完成时取消或恢复；
 * 已打款流水支持人工退款冲正，待打款流水支持人工抵扣。
 * 所有写操作都会写入操作日志，并通过服务层保留核销动作轨迹。
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Request, Response } from 'express'
import { getErrorMessage, throwNotFound } from '@promo/shared'
import { readAdminById } from '../data/index.js'
import { commissionSettlementService, type CommissionActor } from '../services/index.js'
import { sendError, sendPagination, sendServerError, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { resolveSettlementVoucherPath } from '../utils/settlementVoucherStorage.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import logger from '../utils/logger.js'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function pathParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] || '' : value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function optionalDate(value: unknown): string | undefined {
  const text = optionalString(value)
  return text && DATE_PATTERN.test(text) ? text : undefined
}

/** 当前操作人：优先用管理员真实姓名，读库失败时退回登录态昵称/手机号 */
async function currentActor(req: Request): Promise<CommissionActor> {
  const admin = req.user?.id ? await readAdminById(req.user.id) : null
  return {
    id: req.user?.id || '',
    name: admin?.name || req.user?.nickname || req.user?.phone || req.user?.id || '',
    role: req.user?.role || '',
    ip: req.ip || '',
    userAgent: String(req.headers['user-agent'] || '').slice(0, 500),
  }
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

/** GET /admin/commissions/settlements */
export const listCommissionSettlements = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await commissionSettlementService.listSettlements({
      stage: optionalString(req.query.stage),
      status: optionalString(req.query.status),
      keyword: optionalString(req.query.keyword),
      startDate: optionalDate(req.query.startDate),
      endDate: optionalDate(req.query.endDate),
      page: parsePage(req.query.page),
      pageSize: parsePageSize(req.query.pageSize, 20),
    })
    sendPagination(res, result.list, result.total, result.page, result.pageSize)
  } catch (error) {
    sendServerError(res, error, '查询佣金核销列表失败')
  }
}

/** GET /admin/commissions/settlements/report：净额报表（需先于 :id 路由注册） */
export const getCommissionSettlementReport = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const report = await commissionSettlementService.getSettlementReport({
      stage: optionalString(req.query.stage),
      keyword: optionalString(req.query.keyword),
      startDate: optionalDate(req.query.startDate),
      endDate: optionalDate(req.query.endDate),
    })
    sendSuccess(res, report)
  } catch (error) {
    sendServerError(res, error, '查询佣金结算报表失败')
  }
}

/** GET /admin/commissions/settlements/:id */
export const getCommissionSettlementDetail = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const detail = await commissionSettlementService.getSettlementDetail(
      pathParam(req.params.id)
    )
    sendSuccess(res, detail)
  } catch (error) {
    sendServerError(res, error, '查询佣金核销详情失败')
  }
}

/** POST /admin/commissions/settlements/:id/mark-paid */
export const markCommissionSettlementPaid = async (
  req: Request,
  res: Response
): Promise<void> => {
  const settlementId = pathParam(req.params.id)
  if (!settlementId) {
    sendError(res, '结算单号不能为空', 400)
    return
  }

  try {
    const body = req.body as { remark?: unknown; voucherId?: unknown }
    const result = await commissionSettlementService.markSettlementPaid(
      settlementId,
      {
        remark: optionalString(body.remark),
        voucherId: optionalString(body.voucherId),
      },
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: result.orderId,
      targetName: `结算单 ${settlementId}`,
      detail: `佣金核销：标记${result.status === 'paid' ? '已打款' : result.status}${result.settled ? '，订单已结算' : ''}`,
    })

    sendSuccess(res, result, '已标记为已打款')
  } catch (error) {
    sendServerError(res, error, '标记打款失败')
  }
}

/** POST /admin/commissions/settlements/:id/cancel */
export const cancelCommissionPrepay = async (req: Request, res: Response): Promise<void> => {
  const settlementId = pathParam(req.params.id)
  if (!settlementId) {
    sendError(res, '结算单号不能为空', 400)
    return
  }

  try {
    const body = req.body as { remark?: unknown }
    const result = await commissionSettlementService.cancelPrepay(
      settlementId,
      optionalString(body.remark) || '',
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: result.orderId,
      targetName: `结算单 ${settlementId}`,
      detail: '佣金核销：作废预付结算',
      reason: optionalString(body.remark),
    })

    sendSuccess(res, result, result.changed ? '预付已作废' : '预付已处于作废状态')
  } catch (error) {
    sendServerError(res, error, '作废预付失败')
  }
}

/** POST /admin/commissions/settlements/:id/restore */
export const restoreCommissionPrepay = async (req: Request, res: Response): Promise<void> => {
  const settlementId = pathParam(req.params.id)
  if (!settlementId) {
    sendError(res, '结算单号不能为空', 400)
    return
  }

  try {
    const body = req.body as { remark?: unknown }
    const result = await commissionSettlementService.restorePrepay(
      settlementId,
      optionalString(body.remark) || '',
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: result.orderId,
      targetName: `结算单 ${settlementId}`,
      detail: '佣金核销：恢复预付结算',
      reason: optionalString(body.remark),
    })

    sendSuccess(res, result, result.changed ? '预付已恢复' : '预付已处于待打款状态')
  } catch (error) {
    sendServerError(res, error, '恢复预付失败')
  }
}

/** POST /admin/commissions/settlements/:id/reverse */
export const reverseCommissionSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  const settlementId = pathParam(req.params.id)
  if (!settlementId) {
    sendError(res, '结算单号不能为空', 400)
    return
  }

  try {
    const body = req.body as {
      refundNo?: unknown
      amountCents?: unknown
      refundedAt?: unknown
      remark?: unknown
    }
    const result = await commissionSettlementService.reverseSettlement(
      settlementId,
      {
        refundNo: optionalString(body.refundNo) || '',
        amountCents: typeof body.amountCents === 'number' ? body.amountCents : Number.NaN,
        refundedAt: optionalString(body.refundedAt) || '',
        remark: optionalString(body.remark),
      },
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: result.orderId,
      targetName: `结算单 ${settlementId}`,
      detail: result.status === 'canceled'
        ? `佣金核销：退款作废待打款尾款，退款单号 ${result.refundNo}`
        : `佣金核销：退款冲正，退款单号 ${result.refundNo}`,
      reason: optionalString(body.remark),
    })
    sendSuccess(
      res,
      result,
      result.status === 'canceled' ? '退款已登记，待打款尾款已作废' : '退款已登记，佣金已冲正'
    )
  } catch (error) {
    sendServerError(res, error, '人工退款失败')
  }
}

/** POST /admin/commissions/settlements/:id/offset */
export const offsetCommissionSettlement = async (
  req: Request,
  res: Response
): Promise<void> => {
  const settlementId = pathParam(req.params.id)
  if (!settlementId) {
    sendError(res, '结算单号不能为空', 400)
    return
  }

  try {
    const body = req.body as { offsetOrderId?: unknown; remark?: unknown }
    const result = await commissionSettlementService.offsetSettlement(
      settlementId,
      {
        offsetOrderId: optionalString(body.offsetOrderId) || '',
        remark: optionalString(body.remark),
      },
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: result.orderId,
      targetName: `结算单 ${settlementId}`,
      detail: `佣金核销：人工抵扣，欠款订单 ${result.offsetOrderId}`,
      reason: optionalString(body.remark),
    })
    sendSuccess(res, result, '佣金已完成人工抵扣')
  } catch (error) {
    sendServerError(res, error, '人工抵扣失败')
  }
}

/** POST /admin/commissions/settlements/:id/vouchers */
export const uploadCommissionVoucher = async (req: Request, res: Response): Promise<void> => {
  const file = req.file
  if (!file) {
    sendError(res, '请上传凭证文件（支持 JPG/PNG/WebP/PDF）', 400, 400, {
      reason: 'UNSUPPORTED_TYPE',
    })
    return
  }

  try {
    const fileHash = await sha256File(file.path)
    const result = await commissionSettlementService.uploadSettlementVoucher(
      pathParam(req.params.id),
      {
        storageKey: basename(file.filename),
        fileName: decodeMultipartFileName(file.originalname),
        mime: file.mimetype,
        size: file.size,
        fileHash,
      },
      await currentActor(req)
    )
    if (result.reused) {
      await removeFileQuietly(file.path)
    }
    sendSuccess(
      res,
      result.voucher,
      result.reused ? '凭证已存在，返回已有记录' : '凭证上传成功'
    )
  } catch (error) {
    await removeFileQuietly(file.path)
    logger.warn('[佣金核销] 凭证上传失败', { error: getErrorMessage(error, 'upload failed') })
    sendServerError(res, error, '凭证上传失败')
  }
}

/** GET /admin/commissions/prepay-refunds：审核驳回生成的预付款应退款任务 */
export const listPrepayRefunds = async (req: Request, res: Response): Promise<void> => {
  try {
    const status = optionalString(req.query.status)
    const result = await commissionSettlementService.listPrepayRefunds({
      status: status === 'pending' || status === 'refunded' ? status : undefined,
      keyword: optionalString(req.query.keyword),
      page: parsePage(req.query.page),
      pageSize: parsePageSize(req.query.pageSize, 20),
    })
    sendPagination(res, result.list, result.total, result.page, result.pageSize)
  } catch (error) {
    sendServerError(res, error, '查询预付款退款列表失败')
  }
}

/** POST /admin/commissions/prepay-refunds/:id/refund：登记退款并核销任务 */
export const registerPrepayRefund = async (req: Request, res: Response): Promise<void> => {
  const taskId = pathParam(req.params.id)
  if (!taskId) {
    sendError(res, '退款任务号不能为空', 400)
    return
  }

  try {
    const body = req.body as { refundNo?: unknown; refundedAt?: unknown; remark?: unknown }
    const task = await commissionSettlementService.registerPrepayRefund(
      taskId,
      {
        refundNo: optionalString(body.refundNo) || '',
        refundedAt: optionalString(body.refundedAt) || '',
        remark: optionalString(body.remark) || '',
      },
      await currentActor(req)
    )

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'order',
      targetId: task.orderId,
      targetName: `预付款退款 ${task.id}`,
      detail: `预付款退款核销：${(task.amountCents / 100).toFixed(2)} 元，退款单号 ${task.refundNo}`,
      reason: task.reason,
    })

    sendSuccess(res, task, '退款已登记')
  } catch (error) {
    sendServerError(res, error, '登记退款失败')
  }
}

/** GET /admin/commissions/vouchers/:id/download */
export const downloadCommissionVoucher = async (req: Request, res: Response): Promise<void> => {
  try {
    const voucher = await commissionSettlementService.getVoucherForDownload(
      pathParam(req.params.id)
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
      logger.error('[佣金核销] 凭证读取失败', { error: getErrorMessage(error, 'read failed') })
      if (!res.headersSent) {
        sendError(res, '凭证文件读取失败', 500)
      } else {
        res.end()
      }
    })
    stream.pipe(res)
  } catch (error) {
    sendServerError(res, error, '下载凭证失败')
  }
}
