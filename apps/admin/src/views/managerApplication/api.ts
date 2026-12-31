/**
 * 渠道经理入驻审核接口封装（管理端）
 */
import { get, getBlob, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export type ManagerApplicationStatus = 'pending' | 'approved' | 'rejected'
export type ManagerApplicationReviewAction = 'approve' | 'reject'
/** 证照类型：营业执照 / 法人身份证头像页 */
export type ManagerApplicationDocKind = 'license' | 'idcard'

/** 列表出参：手机号已脱敏，证照只有元信息（下载需鉴权） */
export interface AdminManagerApplication {
  id: string
  phoneMasked: string
  teamName: string
  status: ManagerApplicationStatus
  rejectReason: string
  /** 后台开通时填写的核验备注；入驻申请为空串 */
  reviewRemark: string
  handledBy: string
  handledAt: string | null
  managerId: string
  licenseFileName: string
  licenseSize: number
  idCardFileName: string
  idCardSize: number
  createdAt: string
  updatedAt: string
}

export type AdminManagerApplicationListResult = PaginatedResponse<AdminManagerApplication>

export interface ManagerApplicationReviewResult {
  application: AdminManagerApplication
  managerId: string
  teamName: string
}

export async function fetchManagerApplications(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<AdminManagerApplicationListResult> {
  const res = await get<AdminManagerApplicationListResult>('/admin/manager-applications', params)
  return res.data
}

export async function fetchPendingManagerApplicationCount(): Promise<number> {
  const res = await get<{ count: number }>('/admin/manager-applications/pending-count')
  return res.data.count
}

export async function reviewManagerApplication(
  id: string,
  action: ManagerApplicationReviewAction,
  payload: { reason?: string; teamName?: string } = {}
): Promise<ManagerApplicationReviewResult> {
  const res = await put<ManagerApplicationReviewResult>(
    `/admin/manager-applications/${id}/review`,
    {
      action,
      reason: payload.reason || '',
      teamName: payload.teamName || '',
    }
  )
  return res.data
}

/** 证照鉴权下载：必须走 blob，不能当静态 URL 直接打开 */
export async function downloadApplicationDocument(
  id: string,
  kind: ManagerApplicationDocKind
): Promise<Blob> {
  return getBlob(`/admin/manager-applications/${id}/documents/${kind}/download`)
}
