/**
 * 管理端「团队放单管理」接口封装。
 *
 * 团队放单不是渠道列表的一员（渠道管理只展示普通经理），运营单独在这里启停；
 * 停用/恢复复用 P1 的 `PUT /admin/publishers/:managerId/status`，口径完全一致。
 */
import { get, put } from '@promo/shared/utils/request'
import type { PaginatedResponse } from '@promo/shared/types'

/** apply=入驻申请开通 / manual=后台一键开通 */
export type PublisherSource = 'apply' | 'manual'
export type PublisherAccountStatus = 'active' | 'disabled'

export interface AdminPublisherProduct {
  id: string
  title: string
  status: string
}

export interface AdminPublisherItem {
  managerId: string
  userId: string
  /** 已脱敏手机号：列表不返回原值 */
  phoneMasked: string
  userName: string
  source: PublisherSource
  /** 档案开通时间（来源 createdAt） */
  openedAt: string
  /** 最近一次启用时间；停用后仍保留历史值 */
  enabledAt: string | null
  status: PublisherAccountStatus
  products: AdminPublisherProduct[]
}

export async function fetchPublishers(params: {
  page: number
  pageSize: number
}): Promise<PaginatedResponse<AdminPublisherItem>> {
  const res = await get<PaginatedResponse<AdminPublisherItem>>('/admin/publishers', params)
  return res.data
}

export async function updatePublisherAccountStatus(
  managerId: string,
  status: PublisherAccountStatus
): Promise<void> {
  await put(`/admin/publishers/${managerId}/status`, { status })
}
