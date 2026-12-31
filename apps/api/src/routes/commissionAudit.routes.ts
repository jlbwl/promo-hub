/**
 * 佣金「AI 一键审单」路由（仅渠道经理）
 *
 * POST /api/commission-audit/analyze  上传 1-5 张佣金明细截图，识别 + 匹配 → 预览（不改资金状态）
 * POST /api/commission-audit/commit   操作者确认后批量通过审核（只认预览缓存里的匹配结论）
 *
 * 截图仅内存暂存后转入私有目录（不进 /uploads），单张上限 8MB。
 */
import { Router } from 'express'
import multer from 'multer'
import { requireManager, requireFullManager } from '../middleware/auth.js'
import { ocrLimiter } from '../middleware/rateLimit.js'
import { analyzeCommissionAudit, commitCommissionAudit, importCommissionAudit } from '../controllers/commissionAudit.controller.js'
import { MAX_AUDIT_IMAGES } from '../services/CommissionAuditService.js'

const router: Router = Router()

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: MAX_AUDIT_IMAGES },
  fileFilter: (_req, file, callback) => {
    callback(null, file.mimetype.startsWith('image/'))
  }
})

router.post(
  '/commission-audit/analyze',
  ocrLimiter,
  requireManager,
  upload.array('images', MAX_AUDIT_IMAGES),
  analyzeCommissionAudit
)

router.post('/commission-audit/import', ocrLimiter, requireFullManager, importCommissionAudit)

router.post('/commission-audit/commit', ocrLimiter, requireFullManager, commitCommissionAudit)

export default router
