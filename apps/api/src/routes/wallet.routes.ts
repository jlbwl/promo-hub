import { Router } from 'express'
import { requireAdmin, requireAuth } from '../middleware/auth.js'
import { referralWithdrawLimiter } from '../middleware/rateLimit.js'
import { asyncHandler } from '../utils/response.js'
import {
  applyMyWithdraw,
  getMyWallet,
  listMyWalletRecords,
  listMyWithdrawals,
} from '../controllers/wallet.controller.js'
import {
  adminAdjustWallet,
  adminApproveWithdrawal,
  adminCreateWithdrawBatch,
  adminGetWithdrawBatch,
  adminListWalletRecords,
  adminListWalletUsers,
  adminListWithdrawals,
  adminListWithdrawBatches,
  adminMarkWithdrawalFailed,
  adminMarkWithdrawalPaid,
  adminRejectWithdrawal,
  adminRevealWithdrawalAccount,
  adminRunReferralJob,
  adminGetReconciliation,
  adminGetShadowReport,
} from '../controllers/wallet-admin.controller.js'

const router: Router = Router()

// 用户端：钱包总览、流水与提现
router.get('/referral/wallet', requireAuth, asyncHandler(getMyWallet))
router.get('/referral/wallet/records', requireAuth, asyncHandler(listMyWalletRecords))
router.get('/referral/withdrawals', requireAuth, asyncHandler(listMyWithdrawals))
router.post(
  '/referral/withdraw',
  requireAuth,
  referralWithdrawLimiter,
  asyncHandler(applyMyWithdraw)
)

// 管理端：钱包流水、提现审核与批次
router.get('/admin/referral/wallets', requireAdmin, asyncHandler(adminListWalletUsers))
router.get('/admin/referral/wallet/records', requireAdmin, asyncHandler(adminListWalletRecords))
router.get('/admin/referral/withdrawals', requireAdmin, asyncHandler(adminListWithdrawals))
router.post(
  '/admin/referral/withdrawals/:id/reveal-account',
  requireAdmin,
  asyncHandler(adminRevealWithdrawalAccount)
)
router.post(
  '/admin/referral/withdrawals/:id/approve',
  requireAdmin,
  asyncHandler(adminApproveWithdrawal)
)
router.post(
  '/admin/referral/withdrawals/:id/reject',
  requireAdmin,
  asyncHandler(adminRejectWithdrawal)
)
router.post(
  '/admin/referral/withdrawals/:id/paid',
  requireAdmin,
  asyncHandler(adminMarkWithdrawalPaid)
)
router.post(
  '/admin/referral/withdrawals/:id/fail',
  requireAdmin,
  asyncHandler(adminMarkWithdrawalFailed)
)
router.post(
  '/admin/referral/wallets/:userId/adjust',
  requireAdmin,
  asyncHandler(adminAdjustWallet)
)
router.get('/admin/referral/withdraw-batches', requireAdmin, asyncHandler(adminListWithdrawBatches))
router.post(
  '/admin/referral/withdraw-batches',
  requireAdmin,
  asyncHandler(adminCreateWithdrawBatch)
)
router.get(
  '/admin/referral/withdraw-batches/:id',
  requireAdmin,
  asyncHandler(adminGetWithdrawBatch)
)
router.post('/admin/referral/jobs/:name/run', requireAdmin, asyncHandler(adminRunReferralJob))
router.get('/admin/referral/reconciliation', requireAdmin, asyncHandler(adminGetReconciliation))
router.get('/admin/referral/shadow-report', requireAdmin, asyncHandler(adminGetShadowReport))

export default router