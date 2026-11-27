import type { Request, Response } from 'express'
import { AppError } from '@promo/shared'
import { sendError, sendServerError, sendSuccess } from '../utils/response.js'
import { beijingDateKey } from '../utils/timezone.js'
import { platformLedgerService, type LedgerOperator } from '../services/PlatformLedgerService.js'

/**
 * 平台资金台账 · 净额对账控制器（仅管理员）
 * 应收、应付、净额三行分列；导出按来源拆分。
 */

function currentOperator(req: Request): LedgerOperator {
  const user = req.user
  if (!user?.id) {
    throw new AppError('未登录或会话已过期', 401, 401)
  }
  return { id: user.id, role: user.role, name: user.nickname || '' }
}

function sendLedgerError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof AppError) {
    sendError(res, error.message, error.code, error.statusCode, error.details ?? null)
    return
  }
  sendServerError(res, error, fallback)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readQuery(req: Request) {
  return {
    managerId: optionalString(req.query.managerId),
    keyword: optionalString(req.query.keyword),
    startDate: optionalString(req.query.startDate),
    endDate: optionalString(req.query.endDate),
  }
}

/** 净额对账总览：经理/团队维度的应收、应付、净额 */
export const getPlatformLedger = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await platformLedgerService.overview(readQuery(req), currentOperator(req))
    sendSuccess(res, result)
  } catch (error) {
    sendLedgerError(res, error, '加载净额对账失败')
  }
}

/** 按来源导出：source=receivable|payable */
export const exportPlatformLedgerCsv = async (req: Request, res: Response): Promise<void> => {
  try {
    const source = req.query.source === 'payable' ? 'payable' : 'receivable'
    const csv = await platformLedgerService.exportCsv(
      readQuery(req),
      source,
      currentOperator(req)
    )
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="platform-ledger-${source}-${beijingDateKey()}.csv"`
    )
    res.send(csv)
  } catch (error) {
    sendLedgerError(res, error, '导出净额对账失败')
  }
}
