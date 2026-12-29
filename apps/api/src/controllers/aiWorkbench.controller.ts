/**
 * AI 工作台控制器：价格表 + 资料文件识别预览 / 变更提交
 *
 * 仅渠道经理可用；价格表截图与 Word 资料（.docx / .doc）均走内存暂存，不落盘、不进 /uploads。
 * .doc 由服务层转成 .docx（保留内嵌图片）后再解析，转换临时目录即时清理。
 */
import type { Request, Response } from 'express'
import { AppError, getErrorMessage } from '@promo/shared'
import { sendError, sendServerError, sendSuccess } from '../utils/response.js'
import { decodeMultipartFileName } from '../utils/uploadFileName.js'
import logger from '../utils/logger.js'
import { aiWorkbenchService, MAX_DOCS } from '../services/AiWorkbenchService.js'
import type { CommitItemInput } from '../services/AiWorkbenchService.js'
import type { OcrWord, SheetOcrPayload } from '../utils/aiWorkbench/index.js'

/** 前端本地 OCR 结果最多词数（防御性上限，真实价格表约 300 词） */
const MAX_OCR_WORDS = 5000
/** 价格表文本上限：一份 30 行的 markdown 表格约 2-3KB，200KB 足够容纳超长表 */
const MAX_SHEET_TEXT_CHARS = 200_000

/** multer 内存暂存文件（只依赖本功能用到的字段） */
interface UploadedFile {
  originalname: string
  mimetype: string
  buffer: Buffer
}

function readUploadedFiles(req: Request): Record<string, UploadedFile[]> {
  const files = req.files
  if (!files || Array.isArray(files)) return {}
  return files as Record<string, UploadedFile[]>
}

/** 校验并归一化前端上传的 OCR 词列表 */
function parseSheetOcr(raw: unknown): { ok: true; payload: SheetOcrPayload } | { ok: false; message: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, message: 'OCR 数据为空' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: 'OCR 数据格式不正确' }
  }
  const record = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
  const words = Array.isArray(record.words) ? record.words : []
  if (words.length === 0) return { ok: false, message: 'OCR 数据未包含文字' }
  if (words.length > MAX_OCR_WORDS) return { ok: false, message: 'OCR 数据量过大，请重新识别' }

  const normalized: OcrWord[] = []
  for (const item of words) {
    const word = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const text = String(word.text ?? '').trim()
    if (!text) continue
    const x0 = Number(word.x0)
    const y0 = Number(word.y0)
    const x1 = Number(word.x1)
    const y1 = Number(word.y1)
    if (![x0, y0, x1, y1].every((value) => Number.isFinite(value))) continue
    const confidence = Number(word.confidence)
    normalized.push({
      text,
      x0,
      y0,
      x1,
      y1,
      ...(Number.isFinite(confidence) ? { confidence } : {})
    })
  }
  if (normalized.length === 0) return { ok: false, message: 'OCR 数据缺少有效坐标' }
  const width = Number(record.width)
  const height = Number(record.height)
  return {
    ok: true,
    payload: {
      words: normalized,
      ...(Number.isFinite(width) && width > 0 ? { width } : {}),
      ...(Number.isFinite(height) && height > 0 ? { height } : {})
    }
  }
}

/** POST /api/ai-workbench/analyze */
export const analyzeAiWorkbench = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      sendError(res, '仅渠道经理可使用 AI 工作台', 403)
      return
    }

    const files = readUploadedFiles(req)
    const sheetFile = files.priceSheet?.[0]
    const docFiles = (files.docs ?? []).slice(0, MAX_DOCS)
    const body = (req.body ?? {}) as Record<string, unknown>

    let sheetText: string | undefined
    const rawText = body.priceSheetText
    if (rawText !== undefined && rawText !== null && rawText !== '') {
      if (typeof rawText !== 'string') {
        sendError(res, '价格表文本格式不正确', 400, 400, { reason: 'SHEET_TEXT_INVALID' })
        return
      }
      if (rawText.length > MAX_SHEET_TEXT_CHARS) {
        sendError(res, `价格表文本过长（上限 ${MAX_SHEET_TEXT_CHARS} 字符）`, 400, 400, { reason: 'SHEET_TEXT_TOO_LONG' })
        return
      }
      if (rawText.trim()) sheetText = rawText
    }

    let sheetOcr: SheetOcrPayload | undefined
    const rawOcr = body.priceSheetOcr
    if (rawOcr !== undefined && rawOcr !== null && rawOcr !== '') {
      const parsed = parseSheetOcr(rawOcr)
      if (!parsed.ok) {
        sendError(res, parsed.message, 400, 400, { reason: 'OCR_PAYLOAD_INVALID' })
        return
      }
      sheetOcr = parsed.payload
    }

    // 预览里「指定为…」回传的人工归属：{ 资料文件名: 价格单行下标 }
    let sheetRowOverrides: Record<string, number> | undefined
    const rawOverrides = body.sheetRowOverrides
    if (rawOverrides !== undefined && rawOverrides !== null && rawOverrides !== '') {
      let parsedOverrides: unknown = rawOverrides
      if (typeof rawOverrides === 'string') {
        try {
          parsedOverrides = JSON.parse(rawOverrides)
        } catch {
          sendError(res, '人工指定的价格单行格式不正确', 400, 400, { reason: 'SHEET_OVERRIDE_INVALID' })
          return
        }
      }
      if (typeof parsedOverrides !== 'object' || parsedOverrides === null || Array.isArray(parsedOverrides)) {
        sendError(res, '人工指定的价格单行格式不正确', 400, 400, { reason: 'SHEET_OVERRIDE_INVALID' })
        return
      }
      const entries = Object.entries(parsedOverrides as Record<string, unknown>).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isInteger(entry[1]) && entry[1] >= 0
      )
      if (entries.length > 0) sheetRowOverrides = Object.fromEntries(entries)
    }

    if (!sheetFile && !sheetOcr && !sheetText) {
      sendError(res, '请上传价格表截图，或粘贴价格表文本', 400, 400, { reason: 'NO_PRICE_SHEET' })
      return
    }
    if (docFiles.length === 0) {
      sendError(res, '请上传至少一个资料文件（.docx）', 400, 400, { reason: 'NO_DOCX' })
      return
    }

    const result = await aiWorkbenchService.analyze({
      managerId: user.id,
      batchToken: typeof body.batchToken === 'string' ? body.batchToken : undefined,
      defaultCategoryId: typeof body.defaultCategoryId === 'string' ? body.defaultCategoryId : undefined,
      sheetOcr,
      sheetText,
      sheetImage: sheetFile?.buffer,
      sheetRowOverrides,
      docs: docFiles.map((file) => ({
        // multer/busboy 按 latin1 解码 multipart filename，中文名需还原为 UTF-8
        fileName: decodeMultipartFileName(file.originalname),
        buffer: file.buffer
      }))
    })

    sendSuccess(res, result, '识别完成')
  } catch (error) {
    if (error instanceof AppError && error.code === 503) {
      sendError(res, error.message, 503, 503, { reason: 'AI_OCR_UNAVAILABLE' })
      return
    }
    logger.error('[AI 工作台] 识别失败', { error: getErrorMessage(error) })
    sendServerError(res, error, '识别失败')
  }
}

/** POST /api/ai-workbench/commit */
export const commitAiWorkbench = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      sendError(res, '仅渠道经理可使用 AI 工作台', 403)
      return
    }
    const body = (req.body ?? {}) as Record<string, unknown>
    const batchToken = typeof body.batchToken === 'string' ? body.batchToken.trim() : ''
    if (!batchToken) {
      sendError(res, '缺少批次标识，请重新识别', 400)
      return
    }
    const rawItems = Array.isArray(body.items) ? body.items : []
    if (rawItems.length === 0) {
      sendError(res, '请选择要执行的行', 400)
      return
    }

    const items: CommitItemInput[] = rawItems.map((item) => {
      const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      return {
        itemKey: String(record.itemKey ?? ''),
        ...(record.execute === false ? { execute: false } : {}),
        ...(typeof record.title === 'string' ? { title: record.title } : {}),
        ...(record.price === null || record.price === undefined ? {} : { price: Number(record.price) }),
        ...(typeof record.optionLabel === 'string' ? { optionLabel: record.optionLabel } : {}),
        ...(typeof record.description === 'string' ? { description: record.description } : {}),
        ...(typeof record.redirectUrl === 'string' ? { redirectUrl: record.redirectUrl } : {})
      }
    })

    const result = await aiWorkbenchService.commit({
      managerId: user.id,
      batchToken,
      confirmPublishedChanges: body.confirmPublishedChanges === true,
      defaultCategoryId: typeof body.defaultCategoryId === 'string' ? body.defaultCategoryId : undefined,
      items,
      req
    })

    const failed = result.summary.failed
    sendSuccess(res, result, failed > 0 ? `提交完成，${failed} 行失败` : '提交完成')
  } catch (error) {
    logger.error('[AI 工作台] 提交失败', { error: getErrorMessage(error) })
    sendServerError(res, error, '提交失败')
  }
}
