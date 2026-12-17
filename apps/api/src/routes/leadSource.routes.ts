import { Router } from 'express'
import { requireAdmin, requireManager } from '../middleware/auth.js'
import { listLeadSourceHandler, revealLeadPhoneHandler, revokeLeadHandler } from '../controllers/leadSource.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 获客线索明细（管理端）。
 *
 * 权限按契约分两档：
 * - 列表：requireManager（admin + manager，与 lead-roi 看板同组），只出掩码号；
 * - 查看完整号码：requireAdmin（契约 x-pii-policy.decrypt.roles 仅 admin），
 *   单条解密并写 `lead_pii_access_log`，不提供导出整表号码的入口。
 */
const router: Router = Router()

router.get('/admin/leads', requireManager, asyncHandler(listLeadSourceHandler))
router.post('/admin/leads/:leadId/reveal-phone', requireAdmin, asyncHandler(revealLeadPhoneHandler))
// 撤回/删除会清空 PII 且不可恢复：仅 admin（与共识撤回口径一致）
router.post('/admin/leads/:leadId/revoke', requireAdmin, asyncHandler(revokeLeadHandler))

export default router
