/**
 * 线下结算记账闭环（一期）路由
 *
 * 权限：
 * - 经理只能操作自己团队的批次/明细（服务层二次校验，防越权 ID 访问）
 * - 管理员可跨团队查看与操作，并独占复核收款、确认到账、取消批次、对账汇总
 * - 凭证上传走私有目录，下载必须鉴权，不暴露静态 URL
 */
import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import type { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { requireAdmin, requireManager } from '../middleware/auth.js'
import { sendUploadError } from '../utils/response.js'
import { getSettlementVoucherDir } from '../utils/settlementVoucherStorage.js'
import {
  getSettlementCandidates,
  createSettlementBatch,
  listSettlementBatches,
  getSettlementBatch,
  registerSettlementFunding,
  reviewSettlementFunding,
  paySettlementItem,
  confirmSettlementItem,
  cancelSettlementBatch,
  exportSettlementBatch,
  exportSettlementItems,
  listSettlementItems,
  getSettlementReconciliation,
  uploadSettlementVoucher,
  downloadSettlementVoucher,
} from '../controllers/settlement.controller.js'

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

function settlementVoucherUpload(req: Request, res: Response, next: NextFunction): void {
  voucherUpload.single('file')(req, res, (error: unknown) => {
    if (error) {
      sendUploadError(res, error)
      return
    }
    next()
  })
}

router.get('/settlement/candidates', requireManager, getSettlementCandidates)
router.post('/settlement/batches', requireManager, createSettlementBatch)
router.get('/settlement/batches', requireManager, listSettlementBatches)
router.get('/settlement/batches/:id/export', requireManager, exportSettlementBatch)
router.get('/settlement/batches/:id', requireManager, getSettlementBatch)
router.post(
  '/settlement/batches/:id/vouchers',
  requireManager,
  settlementVoucherUpload,
  uploadSettlementVoucher
)
router.put('/settlement/batches/:id/funding', requireManager, registerSettlementFunding)
router.put('/settlement/batches/:id/funding/confirm', requireAdmin, reviewSettlementFunding)
router.post('/settlement/batches/:id/cancel', requireAdmin, cancelSettlementBatch)

router.get('/settlement/items', requireManager, listSettlementItems)
router.get('/settlement/items/export', requireManager, exportSettlementItems)
router.put('/settlement/items/:id/pay', requireManager, paySettlementItem)
router.put('/settlement/items/:id/confirm', requireAdmin, confirmSettlementItem)

router.get('/settlement/reconciliation', requireAdmin, getSettlementReconciliation)
router.get('/settlement/vouchers/:id/download', requireManager, downloadSettlementVoucher)

export default router
