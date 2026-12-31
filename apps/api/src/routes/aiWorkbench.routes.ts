/**
 * AI 工作台路由（仅渠道经理）
 *
 * POST /api/ai-workbench/analyze  multipart：priceSheet(图片) | priceSheetOcr(本地 OCR JSON) | priceSheetText(价格表文本) + docs[](docx/doc)
 * POST /api/ai-workbench/commit   JSON：batchToken + confirmPublishedChanges + items[]
 *
 * 文件仅内存暂存（不落盘、不进 /uploads），单文件 12MB，单次最多 20 个资料文件。
 * 旧版 .doc 由服务层转成 .docx（保留内嵌图片）后解析，转换过程的临时目录会即时清理。
 */
import { Router } from 'express'
import multer from 'multer'
import { requireFullManager } from '../middleware/auth.js'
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
      // 以扩展名为准：浏览器给出的 Word MIME 在不同系统上不一致；真实格式在解析前按文件头识别
      callback(null, /\.(docx|doc)$/i.test(file.originalname))
      return
    }
    callback(null, false)
  }
})

router.post(
  '/ai-workbench/analyze',
  aiWorkbenchLimiter,
  requireFullManager,
  upload.fields([
    { name: 'priceSheet', maxCount: 1 },
    { name: 'docs', maxCount: 20 }
  ]),
  analyzeAiWorkbench
)

router.post('/ai-workbench/commit', aiWorkbenchLimiter, requireFullManager, commitAiWorkbench)

export default router
