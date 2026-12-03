import { Router } from 'express'
import { smsLimiter, loginLimiter } from '../middleware/rateLimit.js'
import { smsSendLimiter } from '../middleware/smsSendLimiter.js'
import { requireAdmin, requireAuth } from '../middleware/auth.js'
import { resourcePermission } from '../middleware/resourcePermission.js'
import {
  getManagers,
  getManagerById,
  createManager,
  deleteManagerWithCascade,
  updateManagerById,
  updateManagerTeamName,
  updateManagerPhone,
  managerLogin,
  impersonateManager,
  exchangeImpersonateTicket,
  sendManagerSmsCode,
  managerSmsLogin,
  verifyManagerById,
  setManagerPassword,
} from '../controllers/manager.controller.js'

const router: Router = Router()

// 经理信息管理
router.get('/managers', requireAdmin, getManagers)
// 经理详情：仅本人或管理员可查看（原公开接口会泄露手机号等敏感信息）
router.get(
  '/managers/:id',
  requireAuth,
  resourcePermission({
    resourceType: 'manager',
    action: 'read',
    adminOverride: true
  }),
  getManagerById
)
router.post('/managers', requireAdmin, createManager)
router.delete('/managers/:id', requireAdmin, deleteManagerWithCascade)
router.put('/managers/:id', requireAdmin, updateManagerById)

// 更新经理团队名称
router.put(
  '/managers/:id/team-name',
  requireAuth,
  resourcePermission({
    resourceType: 'manager',
    action: 'update',
    adminOverride: true
  }),
  updateManagerTeamName
)

// 管理端代维护渠道手机号（渠道尚未接入真实渠道，仅管理员可改）
router.put('/managers/:id/phone', requireAdmin, updateManagerPhone)

// 经理登录相关
router.post('/managers/login', loginLimiter, managerLogin)
// 经理端凭管理后台签发的一次性票据换取登录态（代维护）；票据不可猜测且一次性，无需限流
router.post('/managers/impersonate/exchange', exchangeImpersonateTicket)
// 管理后台代维护入口：校验渠道经理登录密码后签发一次性票据
router.post('/managers/:id/impersonate', requireAdmin, loginLimiter, impersonateManager)
router.post('/managers/sms/send', smsLimiter, smsSendLimiter, sendManagerSmsCode)
router.post('/managers/sms/login', loginLimiter, managerSmsLogin)

// 经理验证（仅登录用户可校验账号状态，防止匿名枚举）
router.get('/managers/:id/verify', requireAuth, verifyManagerById)

// 经理密码设置
router.post('/managers/password/set', loginLimiter, setManagerPassword)

export default router
