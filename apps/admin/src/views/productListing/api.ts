/**
 * 商品上架审核工单接口封装（管理端）
 */
import { get, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export type ProductListingRequestStatus = 'pending' | 'approved' | 'rejected'
export type ProductListingReviewAction = 'approve' | 'reject'
/** 工单来源：经理提交 / AI 工作台生成草稿自动提交 */
export type ProductListingRequestSource = 'manager' | 'ai_workbench'

export interface AdminProductListingRequest {
  id: string
  productId: string
  productTitle: string
  managerId: string
  managerName: string
  status: ProductListingRequestStatus
  source?: ProductListingRequestSource
  requestNote: string
  adminRemark: string
  handledBy: string
  handledAt: string | null
  createdAt: string
  updatedAt: string
}

export type AdminProductListingRequestListResult = PaginatedResponse<AdminProductListingRequest>

/** 订单资源分配：visible-all（默认）或指定团队 */
export type ProductTeamScopeMode = 'all' | 'specified'

export interface ProductTeamScopeValue {
  mode: ProductTeamScopeMode
  teamNames: string[]
}

export const EMPTY_TEAM_SCOPE: ProductTeamScopeValue = { mode: 'all', teamNames: [] }

export async function fetchProductListingRequests(params: {
  status?: string
  keyword?: string
  page: number
  pageSize: number
}): Promise<AdminProductListingRequestListResult> {
  const res = await get<AdminProductListingRequestListResult>(
    '/admin/product-listing-requests',
    params
  )
  return res.data
}

export async function reviewProductListingRequest(
  id: string,
  action: ProductListingReviewAction,
  remark?: string,
  teamScope?: ProductTeamScopeValue
): Promise<AdminProductListingRequest> {
  const res = await put<AdminProductListingRequest>(
    `/admin/product-listing-requests/${id}/review`,
    {
      action,
      remark: remark || '',
      ...(teamScope ? { teamScope: teamScope.mode, teamNames: teamScope.teamNames } : {}),
    }
  )
  return res.data
}

export async function fetchPendingProductListingCount(): Promise<number> {
  const res = await get<{ count: number }>('/admin/product-listing-requests/pending-count')
  return res.data.count
}

/** 一键通过时的单条失败明细 */
export interface BatchApproveListingFailure {
  requestId: string
  productId: string
  productTitle: string
  reason: string
}

export interface BatchApproveListingResult {
  total: number
  successCount: number
  failureCount: number
  failures: BatchApproveListingFailure[]
}

/** 一键通过当前所有待审核上架申请（服务端逐条审核，单条失败不影响其它条） */
export async function approveAllPendingProductListingRequests(): Promise<BatchApproveListingResult> {
  const res = await put<BatchApproveListingResult>(
    '/admin/product-listing-requests/approve-all',
    {}
  )
  return res.data
}

/** 团队下拉选项：用户端团队名称去重 */
export async function fetchTeamOptions(): Promise<string[]> {
  const res = await get<{ teams: string[] }>('/admin/team-options')
  return res.data.teams || []
}

/** 批量读取产品当前的订单资源分配（后台列表/弹窗回显） */
export async function fetchProductTeamScopes(
  productIds: string[]
): Promise<Record<string, ProductTeamScopeValue>> {
  if (productIds.length === 0) return {}
  const res = await get<{ scopes: Record<string, ProductTeamScopeValue> }>(
    '/admin/product-team-scopes',
    { ids: productIds.join(',') }
  )
  return res.data.scopes || {}
}

/** 已上架产品调整订单资源分配 */
export async function updateProductTeamScope(
  productId: string,
  value: ProductTeamScopeValue
): Promise<ProductTeamScopeValue> {
  const res = await put<ProductTeamScopeValue>(`/admin/products/${productId}/team-scope`, {
    teamScope: value.mode,
    teamNames: value.teamNames,
  })
  return res.data
}
