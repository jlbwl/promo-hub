/**
 * 线下结算记账闭环（一期）路由
 *
 * 权限：
 * - 经理只能操作自己团队的批次/明细（服务层二次校验，防越权 ID 访问）
 * - 管理员可跨团队查看与操作，并独占复核收款、确认到账、对账汇总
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
  listCommissionPaidBatches,
  listCommissionPaidBatchItems,
  exportCommissionPaidBatch,
  getSettlementBatch,
  registerSettlementFunding,
  reviewSettlementFunding,
  cancelSettlementBatch,
  paySettlementItem,
  confirmSettlementItem,
  exportSettlementBatch,
  exportSettlementItems,
  getTeamTailPreview,
  exportTeamTailPreview,
  getTeamTailBackfillPreview,
  getTeamTailCarryoverHealth,
  generateTeamTailSettlements,
  listTeamTailSettlements,
  getTeamTailSettlementDetail,
  recalculateTeamTailSettlement,
  confirmTeamTailSettlement,
  payTeamTailSettlement,
  reopenTeamTailSettlement,
  adjustTeamTailSettlement,
  batchConfirmTeamTailSettlements,
  batchPayTeamTailSettlements,
  uploadTeamTailSharedVoucher,
  exportTeamTailSettlements,
  uploadTeamTailSettlementVoucher,
  listSettlementItems,
  getSettlementReconciliation,
  uploadSettlementVoucher,
  downloadSettlementVoucher,
} from '../controllers/settlement.controller.js'
import {
  listPlatformReceipts,
  createPlatformReceipt,
  exportPlatformReceiptsCsv,
  getPlatformReceipt,
  adjustPlatformReceiptAmount,
  recalculatePlatformReceipt,
  registerPlatformReceiptPayment,
  reviewPlatformReceipt,
  uploadPlatformReceiptVoucher,
  downloadPlatformReceiptVoucher,
} from '../controllers/platformReceipt.controller.js'
import {
  getPlatformLedger,
  exportPlatformLedgerCsv,
} from '../controllers/platformLedger.controller.js'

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

// 平台应付（预付/尾款已打款）虚拟批次：只读聚合，仅管理员可见，不提供批次类操作
router.get('/settlement/commission-batches', requireAdmin, listCommissionPaidBatches)
router.get('/settlement/commission-batches/items', requireAdmin, listCommissionPaidBatchItems)
router.get('/settlement/commission-batches/export', requireAdmin, exportCommissionPaidBatch)

// 团队尾款预览：复核通过批次的管理端只读聚合，不生成结算单、不改任何状态
router.get('/settlement/batches/:id/team-tail-preview', requireAdmin, getTeamTailPreview)
router.get(
  '/settlement/batches/:id/team-tail-preview/export',
  requireAdmin,
  exportTeamTailPreview
)

// 团队尾款 draft 快照：生成幂等、仅 draft 可重算，不涉及打款
router.get(
  '/settlement/batches/:id/team-tail-settlements',
  requireAdmin,
  listTeamTailSettlements
)
router.post(
  '/settlement/batches/:id/team-tail-settlements',
  requireAdmin,
  generateTeamTailSettlements
)
// 历史批次补生成 dry-run（P4）：只读预览，确认后再调用上面的生成接口
router.get(
  '/settlement/batches/:id/team-tail-settlements/backfill-preview',
  requireAdmin,
  getTeamTailBackfillPreview
)
// 团队尾款只读体检：提示历史漏抵扣挂账，不写库、不自动回填
router.get(
  '/settlement/batches/:id/team-tail-settlements/carryover-health',
  requireAdmin,
  getTeamTailCarryoverHealth
)

// 团队尾款批量处理（P3）：逐单独立事务，单笔失败不影响其他单
router.post(
  '/settlement/batches/:id/team-tail-settlements/batch-confirm',
  requireAdmin,
  batchConfirmTeamTailSettlements
)
router.post(
  '/settlement/batches/:id/team-tail-settlements/batch-pay',
  requireAdmin,
  batchPayTeamTailSettlements
)
router.post(
  '/settlement/batches/:id/team-tail-settlements/shared-voucher',
  requireAdmin,
  settlementVoucherUpload,
  uploadTeamTailSharedVoucher
)
router.get(
  '/settlement/batches/:id/team-tail-settlements/export',
  requireAdmin,
  exportTeamTailSettlements
)
router.get(
  '/settlement/team-tail-settlements/:id',
  requireAdmin,
  getTeamTailSettlementDetail
)
router.post(
  '/settlement/team-tail-settlements/:id/recalculate',
  requireAdmin,
  recalculateTeamTailSettlement
)

// 团队尾款确认与打款：draft → confirmed → paid（净额 0 → no_payment）；挂账单禁止打款
router.post(
  '/settlement/team-tail-settlements/:id/confirm',
  requireAdmin,
  confirmTeamTailSettlement
)
router.post(
  '/settlement/team-tail-settlements/:id/reopen',
  requireAdmin,
  reopenTeamTailSettlement
)
router.post(
  '/settlement/team-tail-settlements/:id/pay',
  requireAdmin,
  payTeamTailSettlement
)
router.post(
  '/settlement/team-tail-settlements/:id/adjust',
  requireAdmin,
  adjustTeamTailSettlement
)
router.post(
  '/settlement/team-tail-settlements/:id/vouchers',
  requireAdmin,
  settlementVoucherUpload,
  uploadTeamTailSettlementVoucher
)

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

// 撤销：服务层校验本经理创建 + 未登记付款 + 未复核通过 + 无团队结算引用
router.post('/settlement/batches/:id/cancel', requireManager, cancelSettlementBatch)

router.get('/settlement/items', requireManager, listSettlementItems)
router.get('/settlement/items/export', requireManager, exportSettlementItems)
router.put('/settlement/items/:id/pay', requireAdmin, paySettlementItem)
router.put('/settlement/items/:id/confirm', requireAdmin, confirmSettlementItem)

router.get('/settlement/reconciliation', requireAdmin, getSettlementReconciliation)
router.get('/settlement/vouchers/:id/download', requireManager, downloadSettlementVoucher)

// 平台资金台账 · 净额对账：应收/应付/净额只读汇总，导出按来源拆分
router.get('/settlement/ledger', requireAdmin, getPlatformLedger)
router.get('/settlement/ledger/export', requireAdmin, exportPlatformLedgerCsv)

// 平台应收（经理 → 平台）：独立载体 platform_receipts，不写旧批次
router.get('/settlement/receipts', requireManager, listPlatformReceipts)
router.get('/settlement/receipts/export', requireAdmin, exportPlatformReceiptsCsv)
router.post('/settlement/receipts', requireAdmin, createPlatformReceipt)
router.get('/settlement/receipts/vouchers/:id/download', requireManager, downloadPlatformReceiptVoucher)
router.get('/settlement/receipts/:id', requireManager, getPlatformReceipt)
router.put('/settlement/receipts/:id/amount', requireAdmin, adjustPlatformReceiptAmount)
router.post('/settlement/receipts/:id/recalculate', requireAdmin, recalculatePlatformReceipt)
router.put('/settlement/receipts/:id/pay', requireManager, registerPlatformReceiptPayment)
router.put('/settlement/receipts/:id/confirm', requireAdmin, reviewPlatformReceipt)
router.post(
  '/settlement/receipts/:id/vouchers',
  requireManager,
  settlementVoucherUpload,
  uploadPlatformReceiptVoucher
)

export default router
