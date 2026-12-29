/**
 * 渠道经理入驻申请路由
 *
 * 权限：
 * - 提交申请：公开（对外分享的入驻表单），按 IP 限流并有唯一索引防重复提交；
 * - 列表 / 审核 / 证照下载：仅管理员，证照只走鉴权下载，不暴露静态 URL。
 */
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import { requireAdmin } from '../middleware/auth.js'
import { managerApplicationLimiter, managerApplicationStatusLimiter } from '../middleware/rateLimit.js'
import { sendUploadError } from '../utils/response.js'
import { getManagerApplicationDocDir } from '../utils/managerApplicationStorage.js'
import {
  ALLOWED_MANAGER_APPLICATION_MIMES,
  MANAGER_APPLICATION_DOC_MAX_SIZE,
} from '../services/ManagerApplicationService.js'
import {
  adminDownloadManagerApplicationDocument,
  adminListManagerApplications,
  adminManagerApplicationPendingCount,
  adminReviewManagerApplication,
  publicManagerApplicationStatus,
  submitManagerApplication,
} from '../controllers/managerApplication.controller.js'

const router: Router = Router()

const applicationDocUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, getManagerApplicationDocDir())
      } catch (error) {
        cb(error as Error, '')
      }
    },
    // 扩展名只取自白名单 MIME，绝不使用 originalname，避免把 html/svg 之类写进私有目录
    filename: (_req, file, cb) => {
      const ext = ALLOWED_MANAGER_APPLICATION_MIMES[file.mimetype] || 'bin'
      cb(null, `${Date.now()}_${randomUUID()}.${ext}`)
    },
  }),
  limits: { fileSize: MANAGER_APPLICATION_DOC_MAX_SIZE, files: 2, fields: 4 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MANAGER_APPLICATION_MIMES[file.mimetype]) {
      cb(null, true)
      return
    }
    const label = file.fieldname === 'license' ? '营业执照' : '法人身份证头像页'
    cb(new AppError(`${label}仅支持 JPG/PNG/WEBP 格式图片`, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST))
  },
})

const applicationDocFields = applicationDocUpload.fields([
  { name: 'license', maxCount: 1 },
  { name: 'idCard', maxCount: 1 },
])

function uploadApplicationDocs(req: Request, res: Response, next: NextFunction): void {
  applicationDocFields(req, res, (error: unknown) => {
    if (error) {
      sendUploadError(res, error)
      return
    }
    next()
  })
}

// 公开入驻申请提交（对外分享的表单页）
router.post('/manager-applications', managerApplicationLimiter, uploadApplicationDocs, submitManagerApplication)

// 公开入驻进度查询（对外分享的查询入口，按手机号限流防枚举）
router.get(
  '/manager-applications/status',
  managerApplicationStatusLimiter,
  publicManagerApplicationStatus
)

// 管理端审核
router.get('/admin/manager-applications', requireAdmin, adminListManagerApplications)
router.get(
  '/admin/manager-applications/pending-count',
  requireAdmin,
  adminManagerApplicationPendingCount
)
router.put('/admin/manager-applications/:id/review', requireAdmin, adminReviewManagerApplication)
router.get(
  '/admin/manager-applications/:id/documents/:kind/download',
  requireAdmin,
  adminDownloadManagerApplicationDocument
)

export default router
