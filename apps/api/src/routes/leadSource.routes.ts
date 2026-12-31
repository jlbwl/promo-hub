import { Router } from 'express'
import { requireAdmin, requireFullManager } from '../middleware/auth.js'
import {
  addLeadFollowHandler,
  listLeadFollowLogsHandler,
  listLeadSourceHandler,
  revealLeadPhoneHandler,
  revokeLeadHandler,
  updateLeadFollowStatusHandler,
} from '../controllers/leadSource.controller.js'
import { asyncHandler } from '../utils/response.js'

/**
 * AI 获客线索明细（管理端）。
 *
 * 权限按契约分两档：
 * - 列表与跟进：requireManager（admin + manager，与 lead-roi 看板同组），只出掩码号；
 * - 查看完整号码：requireAdmin（契约 x-pii-policy.decrypt.roles 仅 admin），
 *   单条解密并写 `lead_pii_access_log`，不提供导出整表号码的入口。
 *
 * 跟进闭环只转发 growth：跟进状态与记录存 growth，promo 不落本地副本；
 * 跟进内容属于个人信息，接口响应不回显手机号明文。
 */
const router: Router = Router()

router.get('/admin/leads', requireFullManager, asyncHandler(listLeadSourceHandler))
// 跟进闭环（manager / admin）：读写 growth 的 follow_status 与 lead_follow_logs
router.get('/admin/leads/:leadId/follow-logs', requireFullManager, asyncHandler(listLeadFollowLogsHandler))
router.post('/admin/leads/:leadId/follow', requireFullManager, asyncHandler(addLeadFollowHandler))
router.put('/admin/leads/:leadId/status', requireFullManager, asyncHandler(updateLeadFollowStatusHandler))
router.post('/admin/leads/:leadId/reveal-phone', requireAdmin, asyncHandler(revealLeadPhoneHandler))
// 撤回/删除会清空 PII 且不可恢复：仅 admin（与共识撤回口径一致）
router.post('/admin/leads/:leadId/revoke', requireAdmin, asyncHandler(revokeLeadHandler))

export default router
