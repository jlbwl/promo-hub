import { Router } from 'express'
import { getErrorMessage } from '@promo/shared'
import { refreshAuthToken, revokeRefreshToken, blacklistAccessToken } from '../middleware/auth.js'
import { sendSuccess, sendError, asyncHandler } from '../utils/response.js'
import logger from '../utils/logger.js'

const router: Router = Router()

export const refreshTokenHandler = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body || {}

  if (!refreshToken) {
    return sendError(res, '缺少刷新令牌', 400)
  }

  try {
    const newTokens = await refreshAuthToken(refreshToken)

    if (newTokens) {
      sendSuccess(res, { token: newTokens.token, refreshToken: newTokens.refreshToken }, 'Token刷新成功')
    } else {
      // 令牌本身无效/过期：401，与依赖故障区分
      sendError(res, '刷新令牌无效或已过期', 401)
    }
  } catch (error) {
    // 缓存/数据库等认证依赖不可用：503，不能伪装成 401 让用户被登出
    logger.error('[Auth] 刷新令牌失败：认证依赖不可用', { error: getErrorMessage(error) })
    sendError(res, '认证服务暂不可用，请稍后重试', 503)
  }
})

export const logoutHandler = asyncHandler(async (req, res) => {
  const { refreshToken } = req.body || {}

  if (refreshToken) {
    await revokeRefreshToken(refreshToken)
  }

  // Plan C: 将当前 Access Token 加入黑名单，使其立即失效
  const authHeader = req.headers?.authorization
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (bearerToken) {
    await blacklistAccessToken(bearerToken)
  }

  sendSuccess(res, null, '退出登录成功')
})

router.post('/auth/refresh', refreshTokenHandler)
router.post('/auth/logout', logoutHandler)

export default router
