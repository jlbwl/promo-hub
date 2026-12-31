import { Request, Response } from 'express'
import { AppError, ErrorCode, HttpStatus, throwBadRequest } from '@promo/shared'
import { asyncHandler, sendSuccess } from '../utils/response.js'
import { publisherAccountService } from '../services/PublisherAccountService.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'

/**
 * 放单者（经理账号子类型）身份与工作台入口。
 *
 * 口径（方案 §8 P1「身份」「开通」）：
 * - `GET /publishers/me`：状态 / 名额 / 产品数，供用户端入口判断；
 * - `POST /publishers/me/workbench-ticket`：本人一次性票据，换取经理端 publisher 会话；
 * - `PUT /admin/publishers/:managerId/status`：运营启停放单资格，停用联动下架产品。
 */

/** 仅用户端账号可操作放单资格（admin 代调用不产生用户身份语义） */
function assertUserAccount(req: Request): string {
  const user = req.user
  if (!user || user.role !== 'user') {
    throw new AppError('仅用户端账号可操作放单资格', ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN)
  }
  return user.id
}

/** GET /publishers/me */
export const getMyPublisherProfile = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const userId = assertUserAccount(req)
  sendSuccess(res, await publisherAccountService.getSelf(userId), 'success')
})

/** POST /publishers/me/workbench-ticket */
export const createMyWorkbenchTicket = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const userId = assertUserAccount(req)
    const result = await publisherAccountService.issueWorkbenchTicket(userId)
    sendSuccess(res, result, '票据已签发')
  }
)

/** PUT /admin/publishers/:managerId/status */
export const updatePublisherStatus = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const managerId = req.params.managerId as string
    const status = req.body?.status
    if (status !== 'active' && status !== 'disabled') {
      throwBadRequest('状态值只能为 active 或 disabled')
    }

    const result = await publisherAccountService.setStatusByManagerId(managerId, status)

    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'manager',
      targetId: managerId,
      targetName: managerId,
      reason: status === 'active' ? '开通放单资格' : '停用放单资格',
      detail: buildAuditDetail({
        summary:
          status === 'active'
            ? '放单资格已恢复（账号启用）'
            : '放单资格已停用（账号停用并下架已上架产品）',
        meta: { 账号类型: '放单者', 放单名额: 1 },
        changes: [
          {
            field: 'accountType',
            label: '放单资格',
            from: status === 'active' ? '已停用' : '已开通',
            to: status === 'active' ? '已开通' : '已停用',
          },
        ],
      }),
    })

    sendSuccess(res, result, status === 'active' ? '已恢复放单资格' : '已停用放单资格')
  }
)
