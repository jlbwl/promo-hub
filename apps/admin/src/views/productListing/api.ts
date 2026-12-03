/**
 * 商品上架审核工单接口封装（管理端）
 */
import { get, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

export type ProductListingRequestStatus = 'pending' | 'approved' | 'rejected'
export type ProductListingReviewAction = 'approve' | 'reject'

export interface AdminProductListingRequest {
  id: string
  productId: string
  productTitle: string
  managerId: string
  managerName: string
  status: ProductListingRequestStatus
  requestNote: string
  adminRemark: string
  handledBy: string
  handledAt: string | null
  createdAt: string
  updatedAt: string
}

export type AdminProductListingRequestListResult = PaginatedResponse<AdminProductListingRequest>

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
  remark?: string
): Promise<AdminProductListingRequest> {
  const res = await put<AdminProductListingRequest>(
    `/admin/product-listing-requests/${id}/review`,
    { action, remark: remark || '' }
  )
  return res.data
}

export async function fetchPendingProductListingCount(): Promise<number> {
  const res = await get<{ count: number }>('/admin/product-listing-requests/pending-count')
  return res.data.count
}
