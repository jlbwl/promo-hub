import { Router } from 'express'
import { requireManager } from '../middleware/auth.js'
import { listLeadSourceHandler, revealLeadPhoneHandler } from '../controllers/leadSource.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 获客线索明细（管理端）。
 *
 * 鉴权沿用统一的 requireManager（admin + manager），不新建第二套权限体系；
 * 与 lead-roi 看板同组，列表只给掩码号；号码解密走单条接口并写
 * `lead_pii_access_log`，不提供导出整表号码的入口。
 */
const router: Router = Router()

router.get('/admin/leads', requireManager, asyncHandler(listLeadSourceHandler))
router.post('/admin/leads/:leadId/reveal-phone', requireManager, asyncHandler(revealLeadPhoneHandler))

export default router
