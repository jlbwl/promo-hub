import type { Request, Response } from 'express'
import { sendSuccess, sendPagination } from '../utils/response.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { promoBannerService, promoMaterialService } from '../services/PromoMaterialService.js'
import type { PromoMaterialRow } from '../data/promoMaterial.js'
import type { PromoBannerRow } from '../data/promoBanner.js'

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  archived: '已归档',
}

const statusLabel = (status: string): string => STATUS_LABELS[status] || status

/** 当前管理员显示名，用于审计日志 */
const adminName = (req: Request): string => req.user?.nickname || req.user?.phone || '未知管理员'

function readPageParams(req: Request): { page: number; pageSize: number } {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1)
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query.pageSize ?? '20'), 10) || 20))
  return { page, pageSize }
}

/** 公开攻略列表：只暴露展示字段，绝不返回正文与后台操作人 */
function toPublicMaterial(material: {
  id: string
  title: string
  summary: string
  coverImage: string
  sort: number
  updatedAt: string
}) {
  return {
    id: material.id,
    title: material.title,
    summary: material.summary,
    coverImage: material.coverImage,
    sort: material.sort,
    updatedAt: material.updatedAt,
  }
}

function toMaterialDetail(material: PromoMaterialRow) {
  return {
    ...toPublicMaterial(material),
    content: material.content,
    contentFormat: material.contentFormat,
  }
}

function toBannerItem(banner: {
  id: string
  title: string
  imageUrl: string
  linkType: string
  materialId: string | null
  linkUrl: string
  materialTitle?: string
  sort: number
}) {
  return {
    id: banner.id,
    title: banner.title,
    imageUrl: banner.imageUrl,
    linkType: banner.linkType,
    materialId: banner.materialId,
    linkUrl: banner.linkUrl,
    materialTitle: banner.materialTitle || '',
    sort: banner.sort,
  }
}

function toAdminBanner(banner: PromoBannerRow & { materialTitle?: string; materialStatus?: string | null }) {
  return {
    ...toBannerItem(banner),
    status: banner.status,
    materialStatus: banner.materialStatus || '',
    startAt: banner.startAt,
    endAt: banner.endAt,
    updatedAt: banner.updatedAt,
  }
}

// ============ 公开接口 ============

/** GET /promo-materials：已发布攻略列表（不含正文） */
export async function getPublicMaterials(_req: Request, res: Response): Promise<void> {
  const list = await promoMaterialService.listPublic()
  sendSuccess(res, { list: list.map(toPublicMaterial) })
}

/** GET /promo-materials/:id：攻略详情，未发布/已下线一律 404 */
export async function getPublicMaterialDetail(req: Request, res: Response): Promise<void> {
  const material = await promoMaterialService.getPublic(req.params.id as string)
  sendSuccess(res, toMaterialDetail(material))
}

/** GET /promo-banners：有效轮播列表 */
export async function getPublicBanners(_req: Request, res: Response): Promise<void> {
  const list = await promoBannerService.listPublic()
  sendSuccess(res, { list: list.map(toBannerItem) })
}

// ============ 管理端：攻略 ============

/** GET /admin/promo-materials */
export async function adminListMaterials(req: Request, res: Response): Promise<void> {
  const { page, pageSize } = readPageParams(req)
  const { list, total } = await promoMaterialService.listAdmin({
    keyword: typeof req.query.keyword === 'string' ? req.query.keyword : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    page,
    pageSize,
  })
  sendPagination(res, list, total, page, pageSize)
}

/** GET /admin/promo-materials/:id：含草稿，用于编辑与预览 */
export async function adminGetMaterial(req: Request, res: Response): Promise<void> {
  const material = await promoMaterialService.getAdmin(req.params.id as string)
  sendSuccess(res, toMaterialDetail(material))
}

/** POST /admin/promo-materials */
export async function adminCreateMaterial(req: Request, res: Response): Promise<void> {
  const material = await promoMaterialService.create(req.body || {}, adminName(req))
  await logAdminOperation(req, {
    operationType: 'create',
    targetType: 'promo',
    targetId: material.id,
    targetName: material.title,
    detail: buildAuditDetail({
      summary: `新建攻略「${material.title}」`,
      meta: { 攻略ID: material.id, 排序: material.sort, 状态: statusLabel(material.status) },
    }),
  })
  sendSuccess(res, toMaterialDetail(material), '创建成功')
}

/** PUT /admin/promo-materials/:id */
export async function adminUpdateMaterial(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  const material = await promoMaterialService.update(id, req.body || {}, adminName(req))
  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'promo',
    targetId: material.id,
    targetName: material.title,
    detail: buildAuditDetail({
      summary: `更新攻略「${material.title}」`,
      meta: { 攻略ID: material.id, 排序: material.sort, 状态: statusLabel(material.status) },
    }),
  })
  sendSuccess(res, toMaterialDetail(material), '更新成功')
}

/** PUT /admin/promo-materials/:id/status：单独上下线 */
export async function adminSetMaterialStatus(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  const material = await promoMaterialService.setStatus(id, req.body?.status, adminName(req))
  await logAdminOperation(req, {
    operationType: material.status === 'published' ? 'update' : 'offline',
    targetType: 'promo',
    targetId: material.id,
    targetName: material.title,
    detail: buildAuditDetail({
      summary: material.status === 'published' ? `上线攻略「${material.title}」` : `下线攻略「${material.title}」`,
      meta: { 攻略ID: material.id, 状态: statusLabel(material.status) },
    }),
  })
  sendSuccess(res, toMaterialDetail(material), material.status === 'published' ? '已上线' : '已下线')
}

/** DELETE /admin/promo-materials/:id：归档（被已上线轮播引用时拒绝） */
export async function adminArchiveMaterial(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  const material = await promoMaterialService.archive(id, adminName(req))
  await logAdminOperation(req, {
    operationType: 'delete',
    targetType: 'promo',
    targetId: material.id,
    targetName: material.title,
    reason: '管理员归档攻略',
    detail: buildAuditDetail({
      summary: `归档攻略「${material.title}」`,
      meta: { 攻略ID: material.id },
    }),
  })
  sendSuccess(res, null, '归档成功')
}

// ============ 管理端：轮播 ============

/** GET /admin/promo-banners */
export async function adminListBanners(_req: Request, res: Response): Promise<void> {
  const list = await promoBannerService.listAdmin()
  sendSuccess(res, { list: list.map(toAdminBanner) })
}

/** POST /admin/promo-banners */
export async function adminCreateBanner(req: Request, res: Response): Promise<void> {
  const banner = await promoBannerService.create(req.body || {}, adminName(req))
  await logAdminOperation(req, {
    operationType: 'create',
    targetType: 'promo',
    targetId: banner.id,
    targetName: banner.title || banner.id,
    detail: buildAuditDetail({
      summary: `新建首页轮播「${banner.title || banner.id}」`,
      meta: { 轮播ID: banner.id, 跳转类型: banner.linkType, 状态: statusLabel(banner.status) },
    }),
  })
  sendSuccess(res, banner, '创建成功')
}

/** PUT /admin/promo-banners/:id */
export async function adminUpdateBanner(req: Request, res: Response): Promise<void> {
  const banner = await promoBannerService.update(req.params.id as string, req.body || {}, adminName(req))
  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'promo',
    targetId: banner.id,
    targetName: banner.title || banner.id,
    detail: buildAuditDetail({
      summary: `更新首页轮播「${banner.title || banner.id}」`,
      meta: { 轮播ID: banner.id, 跳转类型: banner.linkType, 状态: statusLabel(banner.status) },
    }),
  })
  sendSuccess(res, banner, '更新成功')
}

/** PUT /admin/promo-banners/:id/status */
export async function adminSetBannerStatus(req: Request, res: Response): Promise<void> {
  const banner = await promoBannerService.setStatus(req.params.id as string, req.body?.status, adminName(req))
  await logAdminOperation(req, {
    operationType: banner.status === 'published' ? 'update' : 'offline',
    targetType: 'promo',
    targetId: banner.id,
    targetName: banner.title || banner.id,
    detail: buildAuditDetail({
      summary:
        banner.status === 'published'
          ? `上线首页轮播「${banner.title || banner.id}」`
          : `下线首页轮播「${banner.title || banner.id}」`,
      meta: { 轮播ID: banner.id, 状态: statusLabel(banner.status) },
    }),
  })
  sendSuccess(res, banner, banner.status === 'published' ? '已上线' : '已下线')
}

/** DELETE /admin/promo-banners/:id */
export async function adminArchiveBanner(req: Request, res: Response): Promise<void> {
  const id = req.params.id as string
  await promoBannerService.archive(id)
  await logAdminOperation(req, {
    operationType: 'delete',
    targetType: 'promo',
    targetId: id,
    targetName: id,
    reason: '管理员归档轮播',
    detail: buildAuditDetail({ summary: '归档首页轮播', meta: { 轮播ID: id } }),
  })
  sendSuccess(res, null, '归档成功')
}
