import { Request, Response } from 'express'
import { AppError, ErrorCode, HttpStatus, throwBadRequest } from '@promo/shared'
import { asyncHandler, sendPagination, sendSuccess } from '../utils/response.js'
import { publisherAccountService } from '../services/PublisherAccountService.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail, maskPhone } from '../utils/auditDetail.js'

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

/** POST /admin/publishers —— 管理员对已有用户一键开通放单资格 */
export const openPublisherForUser = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const body = req.body as { userId?: unknown; remark?: unknown } | undefined
    const userId = String(body?.userId ?? '').trim()
    if (!userId) throwBadRequest('请选择要开通放单资格的用户')

    // 后台开通不走入驻表单，核验过程必须留痕：备注必填（服务层再校验一次长度与空值）
    const remark = typeof body?.remark === 'string' ? body.remark.trim() : ''
    if (!remark) throwBadRequest('请填写核验备注')

    const result = await publisherAccountService.openForUser({
      userId,
      remark,
      handledBy: req.user?.nickname || req.user?.phone || '未知管理员',
    })

    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'managerApplication',
      targetId: result.applicationId,
      targetName: maskPhone(result.phone),
      reason: '后台对已有用户一键开通放单资格',
      detail: buildAuditDetail({
        summary: '管理员对已有用户一键开通放单资格，已创建放单主体并写入审核记录',
        meta: {
          用户ID: result.userId,
          手机号: maskPhone(result.phone),
          放单主体ID: result.managerId,
          审核记录ID: result.applicationId,
          放单名额: 1,
          核验备注: remark,
        },
      }),
    })

    sendSuccess(res, result, '已开通放单资格')
  }
)

/** GET /admin/publishers —— 放单者管理列表（手机号脱敏、来源、开通时间、状态、名下产品） */
export const listPublishers = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(
    100,
    Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20)
  )
  const { list, total } = await publisherAccountService.listPublishers({ page, pageSize })
  sendPagination(res, list, total, page, pageSize)
})

/** GET /publishers/me/quota —— 经理端放单名额（普通经理 canCreate 恒为 true） */
export const getMyManagerQuota = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    if (req.user?.role !== 'manager') {
      throw new AppError('仅经理端账号可查询放单名额', ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN)
    }
    sendSuccess(res, await publisherAccountService.getManagerQuota(req.user.id), 'success')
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
