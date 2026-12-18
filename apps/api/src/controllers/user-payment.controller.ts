/**
 * 用户端「我的 → 收款信息」接口。
 *
 * 权限边界（独立于经理端/管理端）：
 * - 仅登录态 role === 'user' 的推广人员可访问；
 * - 经理、管理员一律 403，经理端不开放收款码查看/编辑。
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
import { maskPhone } from '../utils/phone.js'
import {
  consumeSmsCode,
  deleteSmsCode,
  generateSmsCode,
  saveSmsCode,
  sendSmsCode,
} from '../utils/sms.js'
import { issueSmsVerifyTicket, isSmsVerifyTicketValid } from '../utils/smsVerifyTicket.js'
import type { PaymentQrType } from '../data/index.js'
import {
  PAYMENT_VERIFY_REQUIRED_MESSAGE,
  attachPaymentQrFile,
  getPaymentCardOfUser,
  removePaymentQrFile,
  updatePaymentCardOfUser,
} from '../services/PaymentCardService.js'

const PHONE_PATTERN = /^1[3-9]\d{9}$/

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
      cardNo: body.cardNo,
      alipayQrFileId: body.alipayQrFileId,
      wechatQrFileId: body.wechatQrFileId,
      verifyToken: body.verifyToken,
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

    // 上传会直接写卡片，必须先有本次提交的短信验证凭证（只读校验，最终提交时才消费）
    const verifyToken = (req.body as Record<string, unknown>)?.verifyToken
    if (!(await isSmsVerifyTicketValid(verifyToken, userId))) {
      await removeUploadedFile(file.path)
      sendError(
        res,
        PAYMENT_VERIFY_REQUIRED_MESSAGE,
        ErrorCode.FORBIDDEN,
        HttpStatus.FORBIDDEN
      )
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

    // 删除同样会写卡片，沿用同一验证凭证要求
    const verifyToken = (req.body as Record<string, unknown>)?.verifyToken
    if (!(await isSmsVerifyTicketValid(verifyToken, userId))) {
      sendError(
        res,
        PAYMENT_VERIFY_REQUIRED_MESSAGE,
        ErrorCode.FORBIDDEN,
        HttpStatus.FORBIDDEN
      )
      return
    }

    const card = await removePaymentQrFile(userId, type)
    sendSuccess(res, card, '收款码已删除')
  }
)

/**
 * POST /users/me/payment-sms/send
 * 向当前登录账号手机号发送验证码：号码只从登录态取，不下发给前端；
 * 复用 /users/sms/send 同一套验证码生成、5 分钟有效期与手机号/IP 频控。
 */
export const sendMyPaymentSmsCode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    if (!userId) return

    const phone = req.user?.phone || ''
    if (!PHONE_PATTERN.test(phone)) {
      sendError(
        res,
        '账号未绑定有效手机号，无法发送验证码',
        ErrorCode.BAD_REQUEST,
        HttpStatus.BAD_REQUEST
      )
      return
    }

    const code = generateSmsCode()
    await saveSmsCode('user-payment', phone, code, 300)

    const result = await sendSmsCode(phone, code)
    if (!result.success) {
      logger.error('SMS code send failed', { phone: maskPhone(phone), reason: result.message })
      await deleteSmsCode('user-payment', phone)
      // 短信通道未配置必须明确报出，不能静默放行
      const message = result.message.includes('未配置')
        ? '短信服务未配置，暂时无法验证提交，请联系管理员'
        : '验证码发送失败，请稍后重试'
      sendError(res, message, ErrorCode.INTERNAL_SERVER_ERROR, HttpStatus.INTERNAL_SERVER_ERROR)
      return
    }
    sendSuccess(res, { expiresIn: 300 }, '验证码已发送')
  }
)

/** POST /users/me/payment-verify：校验 6 位短信验证码，通过后签发 5 分钟一次性凭证 */
export const verifyMyPaymentSmsCode = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = resolveTeamUserId(req, res)
    if (!userId) return

    const code = String((req.body as Record<string, unknown>)?.code || '').trim()
    if (!/^\d{6}$/.test(code)) {
      sendError(res, '请输入 6 位短信验证码', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
      return
    }

    const phone = req.user?.phone || ''
    if (!PHONE_PATTERN.test(phone)) {
      sendError(
        res,
        '账号未绑定有效手机号，无法验证',
        ErrorCode.BAD_REQUEST,
        HttpStatus.BAD_REQUEST
      )
      return
    }

    if (!(await consumeSmsCode('user-payment', phone, code))) {
      sendError(
        res,
        '验证码错误或已过期',
        ErrorCode.BAD_REQUEST,
        HttpStatus.BAD_REQUEST
      )
      return
    }

    sendSuccess(res, await issueSmsVerifyTicket(userId), '验证通过')
  }
)
