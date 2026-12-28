import type { Request, Response } from 'express'
import { sendPagination, sendSuccess, sendError } from '../utils/response.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { validatePlainText } from '../utils/textInput.js'
import { formatTeamScopeLabel } from '../utils/teamScopeLabel.js'
import { productListingRequestService } from '../services/ProductListingRequestService.js'

/** 当前管理员显示名，用于审核人留痕 */
const adminName = (req: Request): string => req.user?.nickname || req.user?.phone || '未知管理员'

function readPageParams(req: Request): { page: number; pageSize: number } {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20))
  return { page, pageSize }
}

/** GET /admin/product-listing-requests：分页 + 状态/关键词筛选 */
export async function adminListProductListingRequests(req: Request, res: Response): Promise<void> {
  const { page, pageSize } = readPageParams(req)
  const { list, total } = await productListingRequestService.list({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword : undefined,
    page,
    pageSize,
  })
  sendPagination(res, list, total, page, pageSize)
}

/** GET /admin/product-listing-requests/pending-count：菜单待审核通知数 */
export async function adminProductListingPendingCount(
  _req: Request,
  res: Response
): Promise<void> {
  const count = await productListingRequestService.countPending()
  sendSuccess(res, { count })
}

/** PUT /admin/product-listing-requests/:id/review：审核通过即完成上架（可同时写入订单资源分配） */
export async function adminReviewProductListingRequest(
  req: Request,
  res: Response
): Promise<void> {
  const id = req.params.id as string
  const action = typeof req.body?.action === 'string' ? req.body.action.trim() : ''
  const remark = typeof req.body?.remark === 'string' ? req.body.remark : ''
  // 订单资源分配：审核弹窗可同时提交「全部团队 / 指定团队」，未提交则保持产品原有分配
  const hasTeamScope = req.body?.teamScope !== undefined || req.body?.teamNames !== undefined
  const teamScopeInput = hasTeamScope
    ? { mode: req.body?.teamScope, teamNames: req.body?.teamNames }
    : undefined

  const invalidRemark = validatePlainText(remark, {
    label: '审核意见',
    maxLength: 500,
    allowEmpty: action === 'approve',
  })
  if (invalidRemark) {
    sendError(res, invalidRemark, 400)
    return
  }

  const result = await productListingRequestService.review(
    id,
    action,
    remark,
    adminName(req),
    teamScopeInput
  )
  const approved = result.action === 'approve'
  await logAdminOperation(req, {
    operationType: approved ? 'update' : 'offline',
    targetType: 'product',
    targetId: result.productId,
    targetName: result.productTitle,
    reason: remark.trim(),
    detail: buildAuditDetail({
      summary: approved
        ? `审核通过产品「${result.productTitle}」上架申请`
        : `驳回产品「${result.productTitle}」上架申请`,
      meta: {
        工单ID: result.request.id,
        产品ID: result.productId,
        来源: result.request.source === 'ai_workbench' ? 'AI 工作台生成草稿' : '经理提交',
        审核结果: approved ? '通过' : '驳回',
        审核意见: remark.trim() || '无',
        订单资源分配: result.teamScope ? formatTeamScopeLabel(result.teamScope) : '未变更',
      },
    }),
  })

  sendSuccess(
    res,
    result.request,
    approved
      ? `审核通过，商品已上架${result.linkConflictNotice ? `；${result.linkConflictNotice}` : ''}`
      : '已驳回上架申请'
  )
}
