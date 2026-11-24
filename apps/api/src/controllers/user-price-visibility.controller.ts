/**
 * 用户端「价格可见性」偏好接口。
 *
 * 权限与继承边界（独立于收款信息接口）：
 * - GET：团队主账户读本人偏好；员工子账户实时读所属主账户的偏好。
 *   继承走「实时解析」而非授权时复制一份，因此主账户改值后员工下次加载即同步；
 *   员工被撤销授权/解绑设备、或主账户被冻结禁用时，其会话已被 auth 中间件 fail-closed 拒绝，
 *   不存在残留的可见性来源。
 * - PUT：仅团队主账户本人。员工端不提供开关，只能被动继承，故员工一律 403。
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
 * 解析当前身份对应的偏好归属主账户 ID。
 * - role === 'user'：本人即主账户
 * - role === 'employee'：所属主账户（与 cart.controller 同一口径）
 * 员工定位不到所属主账户时按未登录处理，不回退成「查不到就当显示」。
 */
function resolveOwnerUserId(req: Request, res: Response): string | null {
  const authUser = req.user
  if (!authUser) return rejectUnauthenticated(res)
  if (authUser.role === 'user') return authUser.id
  if (authUser.role === 'employee') {
    const ownerId = authUser.userId
    if (!ownerId) return rejectUnauthenticated(res)
    return ownerId
  }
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
      // 员工只能被动继承，开关只在主账户端出现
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
    // 员工端没有开关：偏好只属于主账户，员工只能被动继承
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
