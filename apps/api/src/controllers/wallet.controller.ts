import type { Request, Response } from 'express'
import { throwBadRequest, throwForbidden } from '@promo/shared'
import { asyncHandler, sendPagination, sendSuccess } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { walletService } from '../services/WalletService.js'

function requireMainUser(req: Request): string {
  if (!req.user || req.user.role !== 'user') {
    throwForbidden('仅主账户可使用钱包功能')
  }
  return req.user.id
}

function readDate(value: unknown, label: string): string | undefined {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throwBadRequest(`${label}格式应为 YYYY-MM-DD`)
  }
  return text
}

export const getMyWallet = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = requireMainUser(req)
  const data = await walletService.getMyWallet(userId)
  sendSuccess(res, data, '获取成功')
})

export const listMyWalletRecords = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = requireMainUser(req)
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const { list, total } = await walletService.listMyWalletRecords({
      userId,
      type: String(req.query.type ?? '').trim() || undefined,
      status: String(req.query.status ?? '').trim() || undefined,
      startDate: readDate(req.query.startDate, '开始日期'),
      endDate: readDate(req.query.endDate, '结束日期'),
      page,
      pageSize,
    })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const listMyWithdrawals = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = requireMainUser(req)
    const page = parsePage(req.query.page)
    const pageSize = parsePageSize(req.query.pageSize, 20)
    const { list, total } = await walletService.listMyWithdrawals({ userId, page, pageSize })
    sendPagination(res, list, total, page, pageSize)
  }
)

export const applyMyWithdraw = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = requireMainUser(req)
    const data = await walletService.applyWithdraw({
      userId,
      amountCents: Number(req.body?.amountCents),
      idempotencyKey: String(req.body?.idempotencyKey ?? ''),
    })
    sendSuccess(res, data, '提现申请已提交')
  }
)