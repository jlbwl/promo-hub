/**
 * 佣金核销路由（仅管理员）
 *
 * 列表/详情：查看预付与尾款流水、动作轨迹与凭证；
 * 写操作：标记已打款、作废/恢复预付、退款冲正、人工抵扣、上传凭证；
 * 凭证存私有目录，下载必须鉴权，不暴露静态 URL。
 */
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { requireAdmin } from '../middleware/auth.js'
import { sendUploadError } from '../utils/response.js'
import { getSettlementVoucherDir } from '../utils/settlementVoucherStorage.js'
import {
  listCommissionSettlements,
  getCommissionSettlementDetail,
  getCommissionSettlementReport,
  markCommissionSettlementPaid,
  cancelCommissionPrepay,
  restoreCommissionPrepay,
  reverseCommissionSettlement,
  offsetCommissionSettlement,
  uploadCommissionVoucher,
  downloadCommissionVoucher,
  listPrepayRefunds,
  registerPrepayRefund,
} from '../controllers/commissionSettlement.controller.js'

const router: Router = Router()

const ALLOWED_VOUCHER_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

const voucherUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try {
        cb(null, getSettlementVoucherDir())
      } catch (error) {
        cb(error as Error, '')
      }
    },
    filename: (_req, file, cb) => {
      const ext = ALLOWED_VOUCHER_MIMES[file.mimetype] || 'bin'
      cb(null, `${Date.now()}_${randomUUID()}.${ext}`)
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    // 类型不合法时静默丢弃，由控制器统一返回 UNSUPPORTED_TYPE
    cb(null, Boolean(ALLOWED_VOUCHER_MIMES[file.mimetype]))
  },
})

function commissionVoucherUpload(req: Request, res: Response, next: NextFunction): void {
  voucherUpload.single('file')(req, res, (error: unknown) => {
    if (error) {
      sendUploadError(res, error)
      return
    }
    next()
  })
}

router.get('/admin/commissions/settlements', requireAdmin, listCommissionSettlements)
// 报表路由必须先于 :id，避免 report 被当成结算单号
router.get('/admin/commissions/settlements/report', requireAdmin, getCommissionSettlementReport)
// 审核驳回生成的预付款应退款：列表 + 核销（路径独立，不受 settlements/:id 影响）
router.get('/admin/commissions/prepay-refunds', requireAdmin, listPrepayRefunds)
router.post('/admin/commissions/prepay-refunds/:id/refund', requireAdmin, registerPrepayRefund)
router.get('/admin/commissions/settlements/:id', requireAdmin, getCommissionSettlementDetail)
router.post(
  '/admin/commissions/settlements/:id/mark-paid',
  requireAdmin,
  markCommissionSettlementPaid
)
router.post('/admin/commissions/settlements/:id/cancel', requireAdmin, cancelCommissionPrepay)
router.post('/admin/commissions/settlements/:id/restore', requireAdmin, restoreCommissionPrepay)
router.post('/admin/commissions/settlements/:id/reverse', requireAdmin, reverseCommissionSettlement)
router.post('/admin/commissions/settlements/:id/offset', requireAdmin, offsetCommissionSettlement)
router.post(
  '/admin/commissions/settlements/:id/vouchers',
  requireAdmin,
  commissionVoucherUpload,
  uploadCommissionVoucher
)
router.get('/admin/commissions/vouchers/:id/download', requireAdmin, downloadCommissionVoucher)

export default router
