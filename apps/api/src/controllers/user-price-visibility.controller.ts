/**
 * 用户端「产品大厅展示偏好」接口。
 *
 * 同一份按账号持久化的偏好里承载两个互相独立的开关：
 * - priceHidden：产品价格是否遮挡（大厅、详情、收藏共用）。
 * - prepayHidden：产品大厅卡片上的预付比例是否隐藏（只影响大厅列表卡片）。
 *
 * 权限边界（独立于收款信息接口）：
 * - GET：登录用户读本人偏好。
 * - PUT：仅用户本人可切换。
 * - 经理/管理员：两个接口都 403，该偏好只属于用户端账号体系。
 */
import type { NextFunction, Request, Response } from 'express'
import { ErrorCode, HttpStatus } from '@promo/shared'
import type { PriceVisibility } from '@promo/shared/types'
import {
  readUserPrepayHidden,
  readUserPriceHidden,
  updateUserPrepayHidden,
  updateUserPriceHidden,
} from '../data/index.js'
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
    const [priceHidden, prepayHidden] = await Promise.all([
      readUserPriceHidden(ownerId),
      readUserPrepayHidden(ownerId),
    ])
    const payload: PriceVisibility = {
      priceHidden,
      prepayHidden,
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

    const body = (req.body || {}) as { hidden?: unknown; prepayHidden?: unknown }
    const { hidden, prepayHidden } = body
    // 两个开关各自独立：只校验本次请求带上的字段，至少带一个
    if (hidden === undefined && prepayHidden === undefined) {
      sendError(res, 'hidden 或 prepayHidden 必须为布尔值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    if (hidden !== undefined && typeof hidden !== 'boolean') {
      sendError(res, 'hidden 必须为布尔值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    if (prepayHidden !== undefined && typeof prepayHidden !== 'boolean') {
      sendError(res, 'prepayHidden 必须为布尔值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    if (typeof hidden === 'boolean') {
      await updateUserPriceHidden(authUser.id, hidden)
    }
    if (typeof prepayHidden === 'boolean') {
      await updateUserPrepayHidden(authUser.id, prepayHidden)
    }

    // 回显完整偏好：未提交的那一项按服务端现值返回，避免客户端拿半个状态覆盖本地
    const payload: PriceVisibility = {
      priceHidden: typeof hidden === 'boolean' ? hidden : await readUserPriceHidden(authUser.id),
      prepayHidden: typeof prepayHidden === 'boolean' ? prepayHidden : await readUserPrepayHidden(authUser.id),
      canToggle: true
    }
    const message = typeof hidden === 'boolean'
      ? (hidden ? '价格已隐藏' : '价格已显示')
      : (prepayHidden ? '预付已隐藏' : '预付已显示')
    sendSuccess(res, payload, message)
  }
)
