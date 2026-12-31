import { Router } from 'express'
import { requireFullManager } from '../middleware/auth.js'
import { getLeadRoiSummary, listLeadRoiLeads } from '../controllers/leadRoi.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 获客渠道 ROI 只读看板。
 *
 * 鉴权沿用统一的 requireManager（admin + manager），不新建第二套权限体系；
 * 只读，不提供写入、导出与号码解密入口。
 */
const router: Router = Router()

router.get('/admin/lead-roi/summary', requireFullManager, asyncHandler(getLeadRoiSummary))
router.get('/admin/lead-roi/leads', requireFullManager, asyncHandler(listLeadRoiLeads))

export default router
