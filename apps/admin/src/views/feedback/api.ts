/**
 * 意见反馈接口封装（管理端）
 *
 * 反馈提交时的身份信息已落快照，列表直接读 user_feedback，无需联表。
 */
import { get, put } from '@promo/shared/utils/request'

export type FeedbackStatus = 'unread' | 'processed'
export type FeedbackSubmitterRole = 'user' | 'employee' | 'guest'

export interface AdminFeedback {
  id: string
  content: string
  contact: string
  submitterId: string
  submitterRole: FeedbackSubmitterRole
  submitterName: string
  submitterPhone: string
  teamName: string
  source: string
  status: FeedbackStatus
  handledBy: string
  handledAt: string | null
  createdAt: string
}

export interface AdminFeedbackListResult {
  list: AdminFeedback[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export async function fetchFeedback(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<AdminFeedbackListResult> {
  const res = await get<AdminFeedbackListResult>('/admin/feedback', params)
  return res.data
}

export async function setFeedbackStatus(
  id: string,
  status: FeedbackStatus
): Promise<AdminFeedback> {
  const res = await put<AdminFeedback>(`/admin/feedback/${id}/status`, { status })
  return res.data
}

export async function fetchFeedbackUnreadCount(): Promise<number> {
  const res = await get<{ count: number }>('/admin/feedback/unread-count')
  return res.data.count
}
