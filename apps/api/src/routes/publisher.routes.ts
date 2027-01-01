import { Router } from 'express'
import { requireAdmin, requireManager, requireUser } from '../middleware/auth.js'
import {
  createMyWorkbenchTicket,
  getMyManagerQuota,
  getMyPublisherProfile,
  listPublishers,
  openPublisherForUser,
  updatePublisherStatus,
} from '../controllers/publisher.controller.js'

/**
 * 团队放单（「我要放单」）身份与运营启停接口。
 *
 * 注意注册顺序：`/publishers/me` 必须在任何 `/publishers/:id` 之前（当前无通配路由）。
 * 用户端自助接口统一 requireUser；运营启停 requireAdmin。
 */
const router: Router = Router()

router.get('/publishers/me', requireUser, getMyPublisherProfile)
router.post('/publishers/me/workbench-ticket', requireUser, createMyWorkbenchTicket)
// 经理端自助查名额：新建产品按钮禁用口径，名额与占额均以服务端为准
router.get('/publishers/me/quota', requireManager, getMyManagerQuota)
// 后台团队放单管理：列表（手机号脱敏）与对已有用户一键开通
router.get('/admin/publishers', requireAdmin, listPublishers)
router.post('/admin/publishers', requireAdmin, openPublisherForUser)
router.put('/admin/publishers/:managerId/status', requireAdmin, updatePublisherStatus)

export default router
