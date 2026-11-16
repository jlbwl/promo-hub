/**
 * 用户端「我的 → 收款信息」接口。
 *
 * 权限边界（独立于经理端/管理端）：
 * - 仅登录态 role === 'user' 的团队主账户可访问；
 * - 员工子账户、经理、管理员一律 403，经理端不开放收款码查看/编辑。
 */
import { unlink } from 'fs/promises'
import type { NextFunction, Request, Response } from 'express'
import { ErrorCode, HttpStatus, getErrorMessage } from '@promo/shared'
import {
  asyncHandler,
  sendError,
  sendSuccess,
} from '../utils/response.js'
import { validateImageFile } from '../utils/imageProcessor.js'
import logger from '../utils/logger.js'
import type { PaymentQrType } from '../data/index.js'
import {
  attachPaymentQrFile,
  getPaymentCardOfUser,
  removePaymentQrFile,
  updatePaymentCardOfUser,
} from '../services/PaymentCardService.js'

const FORBIDDEN_MESSAGE = '无权访问团队收款信息'

/** 返回当前团队主账户 ID；非主账户直接写响应并返回 null */
function resolveTeamUserId(req: Request, res: Response): string | null {
  const authUser = req.user
  if (!authUser) {
    sendError(res, '未登录或会话已过期', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
    return null
  }
  if (authUser.role !== 'user') {
    sendError(res, FORBIDDEN_MESSAGE, ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN)
    return null
  }
  return authUser.id
}

function parseQrType(value: unknown): PaymentQrType | null {
  return value === 'alipay' || value === 'wechat' ? value : null
}

async function removeUploadedFile(filePath?: string): Promise<void> {
  if (!filePath) return
  try {
    await unlink(filePath)
  } catch (error) {
    logger.warn('[API] 删除用户收款码临时文件失败', {
      path: filePath,
      error: getErrorMessage(error),
    })
  }
}

/** GET /users/me/payment-card */
export const getMyPaymentCard = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    if (!userId) return
    const card = await getPaymentCardOfUser(userId)
    sendSuccess(res, card)
  }
)

/** PUT /users/me/payment-card */
export const updateMyPaymentCard = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    if (!userId) return

    const body = (req.body || {}) as Record<string, unknown>
    const card = await updatePaymentCardOfUser(userId, {
      contactName: body.contactName,
      alipayAccount: body.alipayAccount,
      alipayQrFileId: body.alipayQrFileId,
      wechatQrFileId: body.wechatQrFileId,
    })
    sendSuccess(res, card, '收款信息已保存')
  }
)

/** POST /users/me/payment-qrcode?type=alipay|wechat */
export const uploadMyPaymentQrcode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    const file = req.file
    if (!userId) {
      await removeUploadedFile(file?.path)
      return
    }

    const type = parseQrType(req.query.type || (req.body as Record<string, unknown>)?.type)
    if (!type) {
      await removeUploadedFile(file?.path)
      sendError(res, '收款码类型不正确', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }
    if (!file) {
      sendError(res, '请选择收款码图片', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST, {
        reason: 'NO_FILE',
      })
      return
    }

    const validation = validateImageFile(file)
    if (!validation.valid) {
      await removeUploadedFile(file.path)
      sendError(res, validation.error as string, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST, {
        reason: validation.reason,
      })
      return
    }

    try {
      const view = await attachPaymentQrFile(userId, type, {
        fileName: file.filename,
        mime: file.mimetype,
        size: file.size,
      })
      sendSuccess(res, view, '收款码已上传')
    } catch (error) {
      // 卡片不存在/保存失败时清掉刚落的文件，避免留下无归属图片
      await removeUploadedFile(file.path)
      throw error
    }
  }
)

/** DELETE /users/me/payment-qrcode/:type */
export const deleteMyPaymentQrcode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    if (!userId) return

    const type = parseQrType(req.params.type)
    if (!type) {
      sendError(res, '收款码类型不正确', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const card = await removePaymentQrFile(userId, type)
    sendSuccess(res, card, '收款码已删除')
  }
)
