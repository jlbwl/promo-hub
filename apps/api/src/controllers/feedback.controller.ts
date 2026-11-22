import type { Request, Response } from 'express'
import { sendSuccess, sendPagination } from '../utils/response.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { userFeedbackService } from '../services/UserFeedbackService.js'

/** 当前管理员显示名，用于审计与处理人留痕 */
const adminName = (req: Request): string => req.user?.nickname || req.user?.phone || '未知管理员'

function readPageParams(req: Request): { page: number; pageSize: number } {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20))
  return { page, pageSize }
}

/** POST /feedback：公开提交，登录态由 attachUser 尽力解析 */
export async function submitFeedback(req: Request, res: Response): Promise<void> {
  const feedback = await userFeedbackService.create(req.body || {}, req.user)
  sendSuccess(res, { id: feedback.id }, '已收到，谢谢')
}

/** GET /admin/feedback：分页 + 状态/关键词筛选 */
export async function adminListFeedback(req: Request, res: Response): Promise<void> {
  const { page, pageSize } = readPageParams(req)
  const { list, total } = await userFeedbackService.list({
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword : undefined,
    page,
    pageSize,
  })
  sendPagination(res, list, total, page, pageSize)
}

/** PUT /admin/feedback/:id/status：未读 / 已处理互相切换 */
export async function adminUpdateFeedbackStatus(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  const feedback = await userFeedbackService.setStatus(id, req.body?.status, adminName(req))
  const processed = feedback.status === 'processed'
  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'feedback',
    targetId: feedback.id,
    targetName: feedback.submitterName || feedback.id,
    detail: buildAuditDetail({
      summary: processed ? '标记意见反馈为已处理' : '撤销意见反馈处理状态',
      // 不记录反馈正文，避免 PII 扩散到操作日志
      meta: { 反馈ID: feedback.id, 状态: processed ? '已处理' : '未读' },
    }),
  })
  sendSuccess(res, feedback, processed ? '已处理' : '已撤销')
}

/** GET /admin/feedback/unread-count：菜单未读数 */
export async function adminFeedbackUnreadCount(_req: Request, res: Response): Promise<void> {
  const count = await userFeedbackService.countUnread()
  sendSuccess(res, { count })
}
