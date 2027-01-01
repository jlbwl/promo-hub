import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Request, Response } from 'express'
import { AppError, getErrorMessage, throwNotFound } from '@promo/shared'
import { sendSuccess, sendError, sendServerError } from '../utils/response.js'
import { beijingDateKey } from '../utils/timezone.js'
import { MAX_PAGE, MAX_PAGE_SIZE } from '../utils/pagination.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { resolveSettlementVoucherPath } from '../utils/settlementVoucherStorage.js'
import { writeCsvChunk } from '../utils/csv.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import { platformReceiptService, type ReceiptOperator } from '../services/PlatformReceiptService.js'
import logger from '../utils/logger.js'

/**
 * 平台资金台账 · 应收侧控制器
 * 权限口径：列表/详情/登记付款/上传凭证 允许经理访问自己的应收单；调整/重算/复核/导出仅管理员。
 */

function currentOperator(req: Request): ReceiptOperator {
  const user = req.user
  if (!user?.id) {
    throw new AppError('未登录或会话已过期', 401, 401)
  }
  return { id: user.id, role: user.role, name: user.nickname || '' }
}

function sendReceiptError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof AppError) {
    sendError(res, error.message, error.code, error.statusCode, error.details ?? null)
    return
  }
  sendServerError(res, error, fallback)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function pathParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] || '' : value
}

function parsePage(value: unknown, fallback: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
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

function readListQuery(req: Request) {
  return {
    managerId: optionalString(req.query.managerId),
    status: optionalString(req.query.status),
    keyword: optionalString(req.query.keyword),
    periodStart: optionalString(req.query.periodStart),
    periodEnd: optionalString(req.query.periodEnd),
    page: parsePage(req.query.page, 1, MAX_PAGE),
    pageSize: parsePage(req.query.pageSize, 20, MAX_PAGE_SIZE),
  }
}

/** 应收列表：管理员看全部，经理只看自己 */
export const listPlatformReceipts = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await platformReceiptService.list(readListQuery(req), currentOperator(req))
    sendSuccess(res, result)
  } catch (error) {
    sendReceiptError(res, error, '加载应收列表失败')
  }
}

/** 新建应收单（幂等：同经理同周期返回已有单） */
export const createPlatformReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, unknown>
    const result = await platformReceiptService.ensureReceipt(
      {
        managerId: String(body.managerId || ''),
        periodStart: String(body.periodStart || ''),
        periodEnd: String(body.periodEnd || ''),
        remark: optionalString(body.remark),
      },
      currentOperator(req)
    )
    const receipt = result.receipt as { receiptNo?: string; id?: string }
    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'settlement',
      targetId: String(receipt?.id || ''),
      targetName: receipt?.receiptNo || '应收单',
      detail: result.replayed ? '应收单已存在，返回原单' : '新建应收单',
    })
    sendSuccess(res, result, result.replayed ? '该周期应收单已存在' : '应收单已创建')
  } catch (error) {
    sendReceiptError(res, error, '创建应收单失败')
  }
}

/** 应收详情：含调整留痕与凭证 */
export const getPlatformReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await platformReceiptService.getDetail(pathParam(req.params.id), currentOperator(req))
    sendSuccess(res, result)
  } catch (error) {
    sendReceiptError(res, error, '加载应收详情失败')
  }
}

/** 人工调整应缴金额（仅管理员，留痕） */
export const adjustPlatformReceiptAmount = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, unknown>
    const result = await platformReceiptService.adjustAmount(
      pathParam(req.params.id),
      {
        amount: body.amount as string | number | undefined,
        amountCents: body.amountCents as number | undefined,
        remark: optionalString(body.remark),
      },
      currentOperator(req)
    )
    const receipt = result.receipt as { receiptNo?: string; dueAmountCents?: number }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: receipt?.receiptNo || '应收单',
      detail: `人工调整应缴金额为 ${((receipt?.dueAmountCents || 0) / 100).toFixed(2)} 元`,
    })
    sendSuccess(res, result, '应缴金额已调整')
  } catch (error) {
    sendReceiptError(res, error, '调整应缴金额失败')
  }
}

/** 系统重算应缴金额（仅管理员，仅未登记） */
export const recalculatePlatformReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await platformReceiptService.recalculate(pathParam(req.params.id), currentOperator(req))
    const receipt = result.receipt as { receiptNo?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: receipt?.receiptNo || '应收单',
      detail: '按审核通过订单重算应缴金额',
    })
    sendSuccess(res, result, result.changed ? '应缴金额已重算' : '应缴金额无变化')
  } catch (error) {
    sendReceiptError(res, error, '重算应缴金额失败')
  }
}

/** 经理登记付款（管理员可代登记） */
export const registerPlatformReceiptPayment = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, unknown>
    const result = await platformReceiptService.registerPayment(
      pathParam(req.params.id),
      {
        amount: body.amount as string | number | undefined,
        amountCents: body.amountCents as number | undefined,
        paidAccount: String(body.paidAccount || ''),
        paidVoucherNo: optionalString(body.paidVoucherNo),
        voucherId: optionalString(body.voucherId),
      },
      currentOperator(req)
    )
    const receipt = result.receipt as { receiptNo?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: receipt?.receiptNo || '应收单',
      detail: '登记经理付款到平台',
    })
    sendSuccess(res, result, '付款登记成功，等待平台确认')
  } catch (error) {
    sendReceiptError(res, error, '登记付款失败')
  }
}

/** 平台确认/驳回到账（仅管理员） */
export const reviewPlatformReceipt = async (req: Request, res: Response): Promise<void> => {
  try {
    const body = req.body as { action?: unknown; remark?: unknown }
    const action = body.action === 'reject' ? 'reject' : 'approve'
    const result = await platformReceiptService.reviewPayment(
      pathParam(req.params.id),
      action,
      String(body.remark || ''),
      currentOperator(req)
    )
    const receipt = result.receipt as { receiptNo?: string }
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'settlement',
      targetId: pathParam(req.params.id),
      targetName: receipt?.receiptNo || '应收单',
      reason: String(body.remark || ''),
      detail: action === 'approve' ? '确认收到经理款项' : '驳回经理付款登记',
    })
    sendSuccess(res, result, action === 'approve' ? '已确认到账' : '已驳回')
  } catch (error) {
    sendReceiptError(res, error, '复核应收付款失败')
  }
}

/** 上传收款凭证（私有目录，鉴权下载） */
export const uploadPlatformReceiptVoucher = async (req: Request, res: Response): Promise<void> => {
  const file = req.file
  if (!file) {
    sendError(res, '请上传凭证文件（支持 JPG/PNG/WebP/PDF）', 400, 400, {
      reason: 'UNSUPPORTED_TYPE',
    })
    return
  }
  try {
    const fileHash = await sha256File(file.path)
    const result = await platformReceiptService.uploadVoucher(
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
    logger.warn('[platform-receipt] 凭证上传失败', { error: getErrorMessage(error, 'upload failed') })
    sendReceiptError(res, error, '凭证上传失败')
  }
}

/** 鉴权下载收款凭证 */
export const downloadPlatformReceiptVoucher = async (req: Request, res: Response): Promise<void> => {
  try {
    const voucher = await platformReceiptService.getVoucherForDownload(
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
      logger.error('[platform-receipt] 凭证读取失败', { error: getErrorMessage(error, 'read failed') })
      if (!res.headersSent) {
        sendError(res, '凭证文件读取失败', 500)
      } else {
        res.end()
      }
    })
    stream.pipe(res)
  } catch (error) {
    sendReceiptError(res, error, '下载凭证失败')
  }
}

/** 应收列表导出（仅管理员）：分批读取 + 流式写出，筛选结果全量导出，不截断 */
export const exportPlatformReceiptsCsv = async (req: Request, res: Response): Promise<void> => {
  try {
    const chunks = await platformReceiptService.exportCsv(readListQuery(req), currentOperator(req))
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="platform-receipts-${beijingDateKey()}.csv"`
    )
    res.setHeader('Cache-Control', 'no-store')
    try {
      for await (const chunk of chunks) {
        await writeCsvChunk(res, chunk)
      }
    } catch (error) {
      // 已开始写响应体时无法再改回 JSON：结尾标记显式中断，避免把截断的 CSV 当完整数据
      if (!res.headersSent) throw error
      logger.error('[应收导出] 分批读取失败，导出中止:', { error: getErrorMessage(error) })
      try {
        await writeCsvChunk(res, '#导出中断，数据不完整\n')
      } catch {
        // 连接已断开时忽略写入异常
      }
    }
    res.end()
  } catch (error) {
    sendReceiptError(res, error, '导出行应收列表失败')
  }
}
