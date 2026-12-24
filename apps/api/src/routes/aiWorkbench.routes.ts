/**
 * AI 工作台路由（仅渠道经理）
 *
 * POST /api/ai-workbench/analyze  multipart：priceSheet(图片) | priceSheetOcr(本地 OCR JSON) + docs[](docx)
 * POST /api/ai-workbench/commit   JSON：batchToken + confirmPublishedChanges + items[]
 *
 * 文件仅内存暂存（不落盘、不进 /uploads），单文件 12MB，单次最多 20 个 docx。
 */
import { Router } from 'express'
import multer from 'multer'
import { requireManager } from '../middleware/auth.js'
import { aiWorkbenchLimiter } from '../middleware/rateLimit.js'
import { analyzeAiWorkbench, commitAiWorkbench } from '../controllers/aiWorkbench.controller.js'

const router: Router = Router()

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 21 },
  fileFilter: (_req, file, callback) => {
    if (file.fieldname === 'priceSheet') {
      callback(null, file.mimetype.startsWith('image/'))
      return
    }
    if (file.fieldname === 'docs') {
      // 以扩展名为准：浏览器给出的 docx MIME 在不同系统上不一致
      callback(null, /\.docx$/i.test(file.originalname))
      return
    }
    callback(null, false)
  }
})

router.post(
  '/ai-workbench/analyze',
  aiWorkbenchLimiter,
  requireManager,
  upload.fields([
    { name: 'priceSheet', maxCount: 1 },
    { name: 'docs', maxCount: 20 }
  ]),
  analyzeAiWorkbench
)

router.post('/ai-workbench/commit', aiWorkbenchLimiter, requireManager, commitAiWorkbench)

export default router
