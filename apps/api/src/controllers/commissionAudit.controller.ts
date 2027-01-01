/**
 * 佣金「AI 一键审单」控制器（渠道经理与团队放单）
 *
 * POST /api/commission-audit/analyze  multipart：images[]（可多张截图）
 * POST /api/commission-audit/commit   JSON：batchToken + rows[{ rowKey, orderId }]
 *
 * 识别结果只进预览缓存，不写任何资金状态；审核动作只在 commit 且操作者确认后执行。
 */
import type { Request, Response } from 'express'
import { AppError, getErrorMessage } from '@promo/shared'
import { sendError, sendServerError, sendSuccess } from '../utils/response.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { commissionAuditService } from '../services/CommissionAuditService.js'
import logger from '../utils/logger.js'

interface UploadedFile {
  originalname: string
  mimetype: string
  buffer: Buffer
}

function readImages(req: Request): UploadedFile[] {
  const files = req.files
  if (Array.isArray(files)) return files as UploadedFile[]
  if (files && typeof files === 'object') {
    return Object.values(files as Record<string, UploadedFile[]>).flat()
  }
  return []
}

/** POST /api/commission-audit/analyze */
export const analyzeCommissionAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      sendError(res, '仅渠道经理或团队放单可使用 AI 一键审单', 403)
      return
    }

    const files = readImages(req).filter((file) => file.mimetype.startsWith('image/'))
    if (files.length === 0) {
      sendError(res, '请上传佣金明细截图（JPG / PNG）', 400, 400, { reason: 'NO_IMAGE' })
      return
    }

    // 手工指定表头来源（0 起，对应上传顺序）：仅接受非负整数，其它形态忽略走自动判定
    const rawHeaderIndex = (req.body ?? {}).headerImageIndex
    const parsedHeaderIndex = Number(rawHeaderIndex)
    const headerImageIndex =
      rawHeaderIndex !== undefined && rawHeaderIndex !== null && rawHeaderIndex !== '' &&
      Number.isInteger(parsedHeaderIndex) && parsedHeaderIndex >= 0
        ? parsedHeaderIndex
        : undefined

    const result = await commissionAuditService.analyze({
      managerId: user.id,
      images: files.map((file) => ({
        // multer/busboy 按 latin1 解码 multipart filename，中文名需还原为 UTF-8
        fileName: decodeMultipartFileName(file.originalname),
        mimetype: file.mimetype,
        buffer: file.buffer,
      })),
      ...(headerImageIndex === undefined ? {} : { headerImageIndex }),
    })

    const suffix = result.summary.matched > 0 ? `识别完成，${result.summary.matched} 条唯一命中` : '识别完成，未发现唯一命中'
    sendSuccess(res, result, suffix)
  } catch (error) {
    if (error instanceof AppError && error.code === 503) {
      sendError(res, error.message, 503, 503, { reason: 'OCR_UNAVAILABLE' })
      return
    }
    logger.error('[佣金AI审单] 识别失败', { error: getErrorMessage(error) })
    sendServerError(res, error, '识别失败，请稍后重试')
  }
}

/** POST /api/commission-audit/import */
export const importCommissionAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      sendError(res, '仅渠道经理或团队放单可使用 AI 一键审单', 403)
      return
    }
    const body = (req.body ?? {}) as Record<string, unknown>
    const text = typeof body.text === 'string' ? body.text : ''
    const fileName = typeof body.fileName === 'string' ? body.fileName.trim().slice(0, 120) : ''
    if (!text.trim()) {
      sendError(res, '请粘贴表格内容（Excel 复制的多行文本）或上传 CSV 文件', 400, 400, { reason: 'EMPTY_TEXT' })
      return
    }

    const result = await commissionAuditService.analyzeText({
      managerId: user.id,
      text,
      ...(fileName ? { fileName } : {}),
    })
    const suffix = result.summary.matched > 0
      ? `导入完成，共 ${result.summary.total} 行，${result.summary.matched} 条唯一命中`
      : `导入完成，共 ${result.summary.total} 行，未发现唯一命中`
    sendSuccess(res, result, suffix)
  } catch (error) {
    const err = error as { code?: unknown; data?: unknown }
    if (typeof err.code === 'number' && err.code >= 400 && err.code <= 599) {
      sendError(res, getErrorMessage(error, '导入失败'), err.code, undefined, err.data ?? null)
      return
    }
    logger.error('[佣金AI审单] 导入失败', { error: getErrorMessage(error) })
    sendServerError(res, error, '导入失败，请稍后重试')
  }
}

/** POST /api/commission-audit/commit */
export const commitCommissionAudit = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      sendError(res, '仅渠道经理或团队放单可使用 AI 一键审单', 403)
      return
    }
    const body = (req.body ?? {}) as Record<string, unknown>
    const batchToken = typeof body.batchToken === 'string' ? body.batchToken.trim() : ''
    const rawRows = Array.isArray(body.rows) ? body.rows : []
    const rows = rawRows.map((item) => {
      const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      return { rowKey: String(record.rowKey ?? ''), orderId: String(record.orderId ?? '') }
    })

    const result = await commissionAuditService.commit({
      managerId: user.id,
      batchToken,
      rows,
      operator: {
        id: user.id,
        role: 'manager',
        name: user.nickname || user.phone || '',
        ip: req.ip || '',
        userAgent: typeof req.get === 'function' ? req.get('user-agent') || '' : '',
      },
    })

    // M3：审核属于资金相关动作，逐单留审计轨迹（与单条审核同一口径）
    for (const item of result.results) {
      if (!item.ok) continue
      const isReject = item.action === 'reject'
      await logAdminOperation(req, {
        operationType: 'update',
        targetType: 'order',
        targetId: item.orderId,
        targetName: item.orderSummary || item.orderId,
        reason: 'AI 一键审单',
        detail: buildAuditDetail({
          summary: `AI 一键审单${isReject ? '驳回' : '通过审核'} ${item.orderId}`,
          meta: {
            订单号: item.orderId,
            批次: batchToken,
            截图行: item.rowKey,
            审核结果: isReject ? `驳回（${item.message}）` : '通过',
            来源: 'AI 一键审单（截图/导入识别 + 人工确认）',
          },
        }),
      })
    }

    const failed = result.summary.failed
    sendSuccess(res, result, failed > 0 ? `已执行 ${result.summary.success} 条，${failed} 条失败` : `已执行 ${result.summary.success} 条`)
  } catch (error) {
    const err = error as { code?: unknown; data?: unknown }
    if (typeof err.code === 'number' && err.code >= 400 && err.code <= 599) {
      sendError(res, getErrorMessage(error, '审核失败'), err.code, undefined, err.data ?? null)
      return
    }
    logger.error('[佣金AI审单] 提交失败', { error: getErrorMessage(error) })
    sendServerError(res, error, '审核失败')
  }
}
