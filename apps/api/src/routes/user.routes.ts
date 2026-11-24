import logger from '../utils/logger.js'
import { getErrorMessage } from '@promo/shared'
import { Router } from 'express'
import { smsLimiter, loginLimiter, registerLimiter, paymentUploadLimiter } from '../middleware/rateLimit.js'
import { smsSendLimiter } from '../middleware/smsSendLimiter.js'
import { requireAdmin, requireAuth, refreshAuthToken } from '../middleware/auth.js'
import { resourcePermission } from '../middleware/resourcePermission.js'
import { sendSuccess, sendError, sendUploadError, asyncHandler } from '../utils/response.js'
import { createQrcodeUpload } from '../utils/qrcodeStorage.js'
import {
  registerUser,
} from '../controllers/user-register.controller.js'
import {
  userLogin,
  userSmsLogin,
  setUserPassword,
  userLogout,
} from '../controllers/user-login.controller.js'
import { sendUserSmsCode } from '../controllers/user-sms.controller.js'
import {
  deleteMyPaymentQrcode,
  getMyPaymentCard,
  sendMyPaymentSmsCode,
  updateMyPaymentCard,
  uploadMyPaymentQrcode,
  verifyMyPaymentSmsCode,
} from '../controllers/user-payment.controller.js'
import {
  getMyPriceVisibility,
  updateMyPriceVisibility,
} from '../controllers/user-price-visibility.controller.js'
import {
  getUsers,
  getUserById,
  deleteUser,
  updateUserStatus,
  updateUserTeamName,
} from '../controllers/user-admin.controller.js'

const router: Router = Router()

// 用户端收款信息：仅团队主账户本人可访问，经理/员工/管理员均由 controller 拒绝
const paymentQrSingleFile = createQrcodeUpload().single('file')

router.get('/users/me/payment-card', requireAuth, getMyPaymentCard)
router.put('/users/me/payment-card', requireAuth, updateMyPaymentCard)
router.post(
  '/users/me/payment-qrcode',
  requireAuth,
  paymentUploadLimiter,
  (req, res, next) => {
    paymentQrSingleFile(req, res, (error: unknown) => {
      if (!error) {
        next()
        return
      }
      sendUploadError(res, error)
    })
  },
  uploadMyPaymentQrcode
)
router.delete('/users/me/payment-qrcode/:type', requireAuth, deleteMyPaymentQrcode)

// 收款信息「验证提交」：手机号取自登录态并注入 body，复用 /users/sms/send 的同一套频控
router.post(
  '/users/me/payment-sms/send',
  requireAuth,
  (req, _res, next) => {
    req.body = { ...(req.body || {}), phone: req.user?.phone || '' }
    next()
  },
  smsLimiter,
  smsSendLimiter,
  sendMyPaymentSmsCode
)
router.post('/users/me/payment-verify', requireAuth, loginLimiter, verifyMyPaymentSmsCode)

// 价格可见性偏好：主账户读写本人值；员工只读并实时继承所属主账户值，写一律 403（员工端无开关）
router.get('/users/me/price-visibility', requireAuth, getMyPriceVisibility)
router.put('/users/me/price-visibility', requireAuth, updateMyPriceVisibility)

// 用户注册和登录
router.post('/users/register', registerLimiter, registerUser)
router.post('/users/login', loginLimiter, userLogin)
router.post('/users/sms/send', smsLimiter, smsSendLimiter, sendUserSmsCode)
router.post('/users/sms/login', loginLimiter, userSmsLogin)
router.post('/users/password/set', loginLimiter, setUserPassword)
router.post('/users/logout', requireAuth, userLogout)

// 刷新 Token
export const refreshUserTokenHandler = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body || {}

  if (!refreshToken) {
    sendError(res, 'Refresh Token 不能为空', 400)
    return
  }

  try {
    const tokens = await refreshAuthToken(refreshToken)

    if (!tokens) {
      // 令牌本身无效/过期：401
      sendError(res, 'Refresh Token 无效或已过期', 401)
      return
    }

    sendSuccess(res, tokens, 'Token 刷新成功')
  } catch (error) {
    // 缓存/数据库等认证依赖不可用：503，不能伪装成 401 让用户被登出
    logger.error('Token 刷新失败：认证依赖不可用:', { error: getErrorMessage(error) })
    sendError(res, '认证服务暂不可用，请稍后重试', 503)
  }
})

router.post('/users/refresh', refreshUserTokenHandler)

// 管理后台用户管理（全量用户列表含手机号，仅管理员可访问）
router.get('/users', requireAdmin, getUsers)

// 获取单个用户 - 使用资源级权限验证
router.get(
  '/users/:id',
  requireAuth,
  resourcePermission({
    resourceType: 'user',
    action: 'read',
    adminOverride: true
  }),
  getUserById
)

// 删除用户 - 仅管理员；经理/用户本人不得物理删除账号及订单佣金（H4/H6）
router.delete(
  '/users/:id',
  requireAdmin,
  deleteUser
)

// 更新用户状态 - 仅管理员
router.put('/users/:id/status', requireAdmin, updateUserStatus)

// 更新用户团队名称 - 使用资源级权限验证
router.put(
  '/users/:id/team-name',
  requireAuth,
  resourcePermission({
    resourceType: 'user',
    action: 'update',
    adminOverride: true
  }),
  updateUserTeamName
)

export default router
