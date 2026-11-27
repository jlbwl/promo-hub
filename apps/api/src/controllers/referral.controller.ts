import type { Request, Response } from 'express'
import { throwForbidden } from '@promo/shared'
import { asyncHandler, sendPagination, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { referralService } from '../services/ReferralService.js'

function requireMainUser(req: Request): string {
  if (!req.user || req.user.role !== 'user') {
    throwForbidden('仅主账户可使用邀请功能')
  }
  return req.user.id
}

export const referralTouch = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const code = typeof req.body?.code === 'string' ? req.body.code : ''
  const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'link'
  const result = await referralService.touch({
    code,
    channel,
    ip: req.ip,
    userAgent: req.get('user-agent') || '',
  })
  sendSuccess(res, result, result.valid ? '邀请已受理' : '邀请暂不可用')
})

export const getMyReferral = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = requireMainUser(req)
  const data = await referralService.getMyReferral(userId)
  sendSuccess(res, data, '获取成功')
})

export const listMyReferralLevels = asyncHandler(
  async (_req: Request, res: Response): Promise<void> => {
    const data = await referralService.listMyLevels()
    sendSuccess(res, data, '获取成功')
  }
)

export const getMyReferralFeatures = asyncHandler(
  async (_req: Request, res: Response): Promise<void> => {
    sendSuccess(res, referralService.getFeatures(), '获取成功')
  }
)

export const listMyReferralRelations = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = requireMainUser(req)
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 10)
    const { list, total } = await referralService.listMyRelations(userId, { page, pageSize })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const getMyVerification = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = requireMainUser(req)
  const data = await referralService.getVerification(userId)
  sendSuccess(res, data, '获取成功')
})

export const submitMyVerification = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = requireMainUser(req)
    const body = req.body || {}
    const data = await referralService.submitVerification(userId, {
      realName: typeof body.realName === 'string' ? body.realName : '',
      idCard: typeof body.idCard === 'string' ? body.idCard : '',
      ip: req.ip,
    })
    sendSuccess(res, data, '实名资料已提交')
  }
)