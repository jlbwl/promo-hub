import { Router } from 'express'
import { requireAdmin } from '../middleware/auth.js'
import { feedbackLimiter } from '../middleware/rateLimit.js'
import {
  adminFeedbackUnreadCount,
  adminListFeedback,
  adminUpdateFeedbackStatus,
  submitFeedback,
} from '../controllers/feedback.controller.js'
import { asyncHandler } from '../utils/response.js'

const router: Router = Router()

// 用户端提交：公开，允许游客；按 IP 限流
router.post('/feedback', feedbackLimiter, asyncHandler(submitFeedback))

// 管理端：最小闭环，仅 requireAdmin
router.get('/admin/feedback', requireAdmin, asyncHandler(adminListFeedback))
router.get('/admin/feedback/unread-count', requireAdmin, asyncHandler(adminFeedbackUnreadCount))
router.put('/admin/feedback/:id/status', requireAdmin, asyncHandler(adminUpdateFeedbackStatus))

export default router
