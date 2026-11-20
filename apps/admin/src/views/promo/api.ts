/**
 * 宣传资料接口封装（管理端）
 *
 * 攻略与轮播分离：轮播通过 materialId 引用攻略，文案由前端读攻略标题渲染，
 * 因此后台只管「引用关系 + 上下线」，不需要重复维护轮播文案。
 */
import { del, get, post, put } from '@promo/shared/utils/request'
import type { PromoBannerLinkType, PromoContentFormat, PromoStatus } from '@promo/shared/types'

export interface AdminPromoMaterial {
  id: string
  title: string
  summary: string
  coverImage: string
  content?: string
  contentFormat: PromoContentFormat
  sort: number
  status: PromoStatus
  publishAt: string | null
  endAt: string | null
  bannerRefCount?: number
  updatedAt: string
}

export interface AdminPromoMaterialListResult {
  list: AdminPromoMaterial[]
  total: number
  page: number
  pageSize: number
}

export interface AdminPromoBanner {
  id: string
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  materialTitle: string
  materialStatus: string
  sort: number
  status: PromoStatus
  startAt: string | null
  endAt: string | null
  updatedAt: string
}

export interface PromoMaterialPayload {
  title: string
  summary: string
  coverImage: string
  content: string
  sort: number
  status: PromoStatus
}

export interface PromoBannerPayload {
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  sort: number
  status: PromoStatus
}

export async function fetchMaterials(params: {
  keyword?: string
  status?: string
  page: number
  pageSize: number
}): Promise<AdminPromoMaterialListResult> {
  const res = await get<AdminPromoMaterialListResult>('/admin/promo-materials', params)
  return res.data
}

export async function fetchMaterial(id: string): Promise<AdminPromoMaterial> {
  const res = await get<AdminPromoMaterial>(`/admin/promo-materials/${id}`)
  return res.data
}

export async function createMaterial(payload: PromoMaterialPayload): Promise<AdminPromoMaterial> {
  const res = await post<AdminPromoMaterial>('/admin/promo-materials', payload)
  return res.data
}

export async function updateMaterial(
  id: string,
  payload: PromoMaterialPayload
): Promise<AdminPromoMaterial> {
  const res = await put<AdminPromoMaterial>(`/admin/promo-materials/${id}`, payload)
  return res.data
}

export async function setMaterialStatus(
  id: string,
  status: 'draft' | 'published'
): Promise<AdminPromoMaterial> {
  const res = await put<AdminPromoMaterial>(`/admin/promo-materials/${id}/status`, { status })
  return res.data
}

export async function archiveMaterial(id: string): Promise<void> {
  await del(`/admin/promo-materials/${id}`)
}

export async function fetchBanners(): Promise<AdminPromoBanner[]> {
  const res = await get<{ list: AdminPromoBanner[] }>('/admin/promo-banners')
  return res.data.list
}

export async function createBanner(payload: PromoBannerPayload): Promise<AdminPromoBanner> {
  const res = await post<AdminPromoBanner>('/admin/promo-banners', payload)
  return res.data
}

export async function updateBanner(id: string, payload: PromoBannerPayload): Promise<AdminPromoBanner> {
  const res = await put<AdminPromoBanner>(`/admin/promo-banners/${id}`, payload)
  return res.data
}

export async function setBannerStatus(
  id: string,
  status: 'draft' | 'published'
): Promise<AdminPromoBanner> {
  const res = await put<AdminPromoBanner>(`/admin/promo-banners/${id}/status`, { status })
  return res.data
}

export async function archiveBanner(id: string): Promise<void> {
  await del(`/admin/promo-banners/${id}`)
}

/** 上传轮播 / 攻略封面：服务端统一裁成 1200×600 */
export async function uploadPromoCover(
  file: File
): Promise<{ url: string; width: number; height: number }> {
  const form = new FormData()
  form.append('file', file)
  const res = await post<{ url: string; width: number; height: number }>('/upload/promo-cover', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  return res.data
}
