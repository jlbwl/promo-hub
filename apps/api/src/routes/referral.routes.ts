import { Router } from 'express'
import { requireAdmin, requireAuth } from '../middleware/auth.js'
import {
  referralTouchLimiter,
  referralVerificationLimiter,
} from '../middleware/rateLimit.js'
import { asyncHandler } from '../utils/response.js'
import {
  getMyReferral,
  getMyReferralFeatures,
  getMyVerification,
  listMyReferralLevels,
  listMyReferralRelations,
  referralTouch,
  submitMyVerification,
} from '../controllers/referral.controller.js'
import {
  adminFreezeReferralRelation,
  adminGetReferralSettings,
  adminListReferralLevels,
  adminListReferralRelations,
  adminListReferralVerifications,
  adminRevealReferralVerification,
  adminReviewReferralVerification,
  adminUnfreezeReferralRelation,
  adminUpdateReferralLevels,
  adminUpdateReferralSettings,
} from '../controllers/referral-admin.controller.js'

const router: Router = Router()

// 邀请落地页：公开记录点击，返回 30 天有效的 touchId
router.post('/referral/touch', referralTouchLimiter, asyncHandler(referralTouch))

// 用户端：邀请中心基础信息与实名认证
router.get('/referral/features', requireAuth, asyncHandler(getMyReferralFeatures))
router.get('/referral/me', requireAuth, asyncHandler(getMyReferral))
router.get('/referral/levels', requireAuth, asyncHandler(listMyReferralLevels))
router.get('/referral/relations', requireAuth, asyncHandler(listMyReferralRelations))
router.get('/referral/verification', requireAuth, asyncHandler(getMyVerification))
router.post(
  '/referral/verification',
  requireAuth,
  referralVerificationLimiter,
  asyncHandler(submitMyVerification)
)

// 管理端：实名审核（列表仅掩码，明文查看单独留痕）
router.get(
  '/admin/referral/verifications',
  requireAdmin,
  asyncHandler(adminListReferralVerifications)
)
router.post(
  '/admin/referral/verifications/:id/reveal',
  requireAdmin,
  asyncHandler(adminRevealReferralVerification)
)
router.post(
  '/admin/referral/verifications/:id/review',
  requireAdmin,
  asyncHandler(adminReviewReferralVerification)
)

// 管理端：等级、全局参数与邀请关系风控
router.get('/admin/referral/levels', requireAdmin, asyncHandler(adminListReferralLevels))
router.put('/admin/referral/levels', requireAdmin, asyncHandler(adminUpdateReferralLevels))
router.get('/admin/referral/settings', requireAdmin, asyncHandler(adminGetReferralSettings))
router.put('/admin/referral/settings', requireAdmin, asyncHandler(adminUpdateReferralSettings))
router.get('/admin/referral/relations', requireAdmin, asyncHandler(adminListReferralRelations))
router.post(
  '/admin/referral/relations/:id/freeze',
  requireAdmin,
  asyncHandler(adminFreezeReferralRelation)
)
router.post(
  '/admin/referral/relations/:id/unfreeze',
  requireAdmin,
  asyncHandler(adminUnfreezeReferralRelation)
)

export default router