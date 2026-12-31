import { Router } from 'express'
import { requireAdmin, requireUser } from '../middleware/auth.js'
import {
  createMyWorkbenchTicket,
  getMyPublisherProfile,
  openPublisherForUser,
  updatePublisherStatus,
} from '../controllers/publisher.controller.js'

/**
 * 放单者（「我要放单」）身份与运营启停接口。
 *
 * 注意注册顺序：`/publishers/me` 必须在任何 `/publishers/:id` 之前（当前无通配路由）。
 * 用户端自助接口统一 requireUser；运营启停 requireAdmin。
 */
const router: Router = Router()

router.get('/publishers/me', requireUser, getMyPublisherProfile)
router.post('/publishers/me/workbench-ticket', requireUser, createMyWorkbenchTicket)
// 后台对已有用户一键开通（只有用户账号存在且启用时可用，写审核记录 + 操作日志）
router.post('/admin/publishers', requireAdmin, openPublisherForUser)
router.put('/admin/publishers/:managerId/status', requireAdmin, updatePublisherStatus)

export default router
