/**
 * 用户端「价格可见性」偏好接口。
 *
 * 权限边界（独立于收款信息接口）：
 * - GET：登录用户读本人偏好。
 * - PUT：仅用户本人可切换。
 * - 经理/管理员：两个接口都 403，该偏好只属于用户端账号体系。
 */
import type { NextFunction, Request, Response } from 'express'
import { ErrorCode, HttpStatus } from '@promo/shared'
import type { PriceVisibility } from '@promo/shared/types'
import { readUserPriceHidden, updateUserPriceHidden } from '../data/index.js'
import { asyncHandler, sendError, sendSuccess } from '../utils/response.js'

const FORBIDDEN_MESSAGE = '无权设置价格可见性'

/** 未登录或会话已过期：直接写响应并返回 null */
function rejectUnauthenticated(res: Response): null {
  sendError(res, '未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
  return null
}

/** 非用户端账号（经理/管理员）：直接写响应并返回 null */
function rejectForbidden(res: Response): null {
  sendError(res, FORBIDDEN_MESSAGE, ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN)
  return null
}

/**
 * 解析当前身份的偏好归属用户 ID：仅本人可读写自己的偏好。
 */
function resolveOwnerUserId(req: Request, res: Response): string | null {
  const authUser = req.user
  if (!authUser) return rejectUnauthenticated(res)
  if (authUser.role === 'user') return authUser.id
  return rejectForbidden(res)
}

/** GET /users/me/price-visibility */
export const getMyPriceVisibility = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const ownerId = resolveOwnerUserId(req, res)
    if (!ownerId) return
    const priceHidden = await readUserPriceHidden(ownerId)
    const payload: PriceVisibility = {
      priceHidden,
      canToggle: req.user?.role === 'user'
    }
    sendSuccess(res, payload)
  }
)

/** PUT /users/me/price-visibility */
export const updateMyPriceVisibility = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const authUser = req.user
    if (!authUser) {
      rejectUnauthenticated(res)
      return
    }
    // 偏好只属于用户本人，其它角色一律拒绝
    if (authUser.role !== 'user') {
      rejectForbidden(res)
      return
    }

    const hidden = (req.body || {}).hidden
    if (typeof hidden !== 'boolean') {
      sendError(res, 'hidden 必须为布尔值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    await updateUserPriceHidden(authUser.id, hidden)
    const payload: PriceVisibility = { priceHidden: hidden, canToggle: true }
    sendSuccess(res, payload, hidden ? '价格已隐藏' : '价格已显示')
  }
)
