import { AppError, ErrorCode, HttpStatus } from '@promo/shared'
import {
  archivePromoMaterial,
  countAdminMaterials,
  countPublishedBannersByMaterial,
  findMaterialById,
  findPublicMaterialById,
  insertPromoMaterial,
  listAdminMaterials,
  listPublicMaterials,
  updatePromoMaterial,
  type PromoContentFormat,
  type PromoMaterialInput,
  type PromoMaterialListParams,
  type PromoMaterialListRow,
  type PromoMaterialRow,
  type PromoStatus,
} from '../data/promoMaterial.js'
import {
  archivePromoBanner,
  findBannerById,
  insertPromoBanner,
  listAdminBanners,
  listPublicBanners,
  updatePromoBanner,
  type PromoBannerInput,
  type PromoBannerLinkType,
  type PromoBannerListRow,
  type PromoBannerRow,
} from '../data/promoBanner.js'
import { sanitizeRichText } from '../utils/sanitize.js'

const MATERIAL_STATUSES: PromoStatus[] = ['draft', 'published', 'archived']
const BANNER_LINK_TYPES: PromoBannerLinkType[] = ['none', 'material', 'url', 'feedback']
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/

/** 一期只接受富文本；images 仅作为字段预留，不允许绕过编辑器写入 */
const MATERIAL_FORMATS: PromoContentFormat[] = ['rich_text']

function newId(prefix: 'pm' | 'bn'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function badRequest(message: string): never {
  throw new AppError(message, ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

function notFound(message: string): never {
  throw new AppError(message, ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
}

function conflict(message: string): never {
  throw new AppError(message, ErrorCode.CONFLICT, HttpStatus.CONFLICT)
}

/** 字符串字段：去空白 + 长度上限 */
function readText(value: unknown, label: string, maxLength: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) badRequest(`${label}不能为空`)
    return ''
  }
  if (typeof value !== 'string') badRequest(`${label}格式不正确`)
  const text = value.trim()
  if (required && !text) badRequest(`${label}不能为空`)
  if (text.length > maxLength) badRequest(`${label}不能超过 ${maxLength} 个字符`)
  return text
}

function readSort(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0
  const num = Number(value)
  if (!Number.isFinite(num)) badRequest('排序必须是数字')
  return Math.trunc(num)
}

function readStatus(value: unknown, fallback: PromoStatus): PromoStatus {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string' || !MATERIAL_STATUSES.includes(value as PromoStatus)) {
    badRequest('状态取值不正确')
  }
  return value as PromoStatus
}

/** 生效时间：空 → null；只接受 MySQL DATETIME 可直接比较的格式 */
function readDateTime(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !DATETIME_PATTERN.test(value.trim())) {
    badRequest(`${label}格式应为 YYYY-MM-DD HH:mm:ss`)
  }
  return value.trim()
}

/**
 * 攻略业务规则：
 * - 发布前必须有标题、封面与正文；
 * - 归档前必须没有「已上线」轮播引用，否则先下线轮播；
 * - 正文一律在入库前净化，前端只渲染已净化内容。
 */
export class PromoMaterialService {
  async listPublic(): Promise<PromoMaterialListRow[]> {
    return listPublicMaterials()
  }

  async getPublic(id: string): Promise<PromoMaterialRow> {
    const material = await findPublicMaterialById(id)
    if (!material) notFound('内容不存在或已下线')
    return material
  }

  async listAdmin(params: { keyword?: string; status?: string; page: number; pageSize: number }): Promise<{
    list: PromoMaterialListRow[]
    total: number
  }> {
    const status =
      params.status && params.status !== 'all' && MATERIAL_STATUSES.includes(params.status as PromoStatus)
        ? (params.status as PromoStatus)
        : 'all'
    const query: PromoMaterialListParams = {
      keyword: params.keyword,
      status,
      page: params.page,
      pageSize: params.pageSize,
    }
    const [list, total] = await Promise.all([
      listAdminMaterials(query),
      countAdminMaterials(query),
    ])
    return { list, total }
  }

  async getAdmin(id: string): Promise<PromoMaterialRow> {
    const material = await findMaterialById(id)
    if (!material) notFound('攻略不存在')
    return material
  }

  async create(raw: Record<string, unknown>, adminName: string): Promise<PromoMaterialRow> {
    const input = this.buildInput(raw, adminName)
    if (input.status === 'archived') badRequest('新建时不能直接归档')
    this.assertPublishable(input)
    return insertPromoMaterial(newId('pm'), input, adminName)
  }

  async update(id: string, raw: Record<string, unknown>, adminName: string): Promise<PromoMaterialRow> {
    const current = await findMaterialById(id)
    if (!current) notFound('攻略不存在')

    const patch = this.buildPatch(raw, adminName)
    const merged: PromoMaterialInput = {
      title: patch.title ?? current.title,
      summary: patch.summary ?? current.summary,
      coverImage: patch.coverImage ?? current.coverImage,
      content: patch.content ?? current.content,
      contentFormat: patch.contentFormat ?? current.contentFormat,
      sort: patch.sort ?? current.sort,
      status: patch.status ?? current.status,
      publishAt: patch.publishAt !== undefined ? patch.publishAt : current.publishAt,
      endAt: patch.endAt !== undefined ? patch.endAt : current.endAt,
      updatedBy: adminName,
    }

    if (merged.status === 'published') this.assertPublishable(merged)
    if (merged.status === 'archived') return this.archive(id, adminName)

    const updated = await updatePromoMaterial(id, { ...patch, updatedBy: adminName })
    if (!updated) notFound('攻略不存在')
    return updated
  }

  /** 单独上下线：path 参数只允许 draft / published，归档走 DELETE */
  async setStatus(id: string, status: unknown, adminName: string): Promise<PromoMaterialRow> {
    if (status !== 'draft' && status !== 'published') badRequest('状态只能切换为草稿或发布')
    const current = await findMaterialById(id)
    if (!current) notFound('攻略不存在')
    if (status === 'published') {
      this.assertPublishable({ ...current, status })
    }
    const updated = await updatePromoMaterial(id, { status, updatedBy: adminName })
    if (!updated) notFound('攻略不存在')
    return updated
  }

  async archive(id: string, _adminName: string): Promise<PromoMaterialRow> {
    const current = await findMaterialById(id)
    if (!current) notFound('攻略不存在')
    if (current.status === 'archived') return current

    const refCount = await countPublishedBannersByMaterial(id)
    if (refCount > 0) {
      conflict(`该攻略正被 ${refCount} 张已上线轮播引用，请先下线这些轮播再归档`)
    }

    await archivePromoMaterial(id)
    return this.getAdmin(id)
  }

  private buildInput(raw: Record<string, unknown>, adminName: string): PromoMaterialInput {
    const contentFormat = this.readFormat(raw.contentFormat)
    return {
      title: readText(raw.title, '标题', 200, true),
      summary: readText(raw.summary, '摘要', 500),
      coverImage: readText(raw.coverImage, '封面图', 1000),
      content: contentFormat === 'rich_text' ? sanitizeRichText(readText(raw.content, '正文', 500_000)) : '',
      contentFormat,
      sort: readSort(raw.sort),
      status: readStatus(raw.status, 'draft'),
      publishAt: readDateTime(raw.publishAt, '上线时间'),
      endAt: readDateTime(raw.endAt, '下线时间'),
      updatedBy: adminName,
    }
  }

  private buildPatch(raw: Record<string, unknown>, adminName: string): Partial<PromoMaterialInput> {
    const patch: Partial<PromoMaterialInput> = {}

    if (raw.title !== undefined) patch.title = readText(raw.title, '标题', 200, true)
    if (raw.summary !== undefined) patch.summary = readText(raw.summary, '摘要', 500)
    if (raw.coverImage !== undefined) patch.coverImage = readText(raw.coverImage, '封面图', 1000)
    if (raw.content !== undefined) {
      patch.content = sanitizeRichText(readText(raw.content, '正文', 500_000))
    }
    if (raw.contentFormat !== undefined) patch.contentFormat = this.readFormat(raw.contentFormat)
    if (raw.sort !== undefined) patch.sort = readSort(raw.sort)
    if (raw.status !== undefined) patch.status = readStatus(raw.status, 'draft')
    if (raw.publishAt !== undefined) patch.publishAt = readDateTime(raw.publishAt, '上线时间')
    if (raw.endAt !== undefined) patch.endAt = readDateTime(raw.endAt, '下线时间')
    patch.updatedBy = adminName
    return patch
  }

  private readFormat(value: unknown): PromoContentFormat {
    if (value === undefined || value === null || value === '') return 'rich_text'
    if (typeof value !== 'string' || !MATERIAL_FORMATS.includes(value as PromoContentFormat)) {
      badRequest('正文格式暂只支持富文本')
    }
    return value as PromoContentFormat
  }

  private assertPublishable(input: PromoMaterialInput): void {
    if (input.status !== 'published') return
    if (!input.title) badRequest('发布前请填写标题')
    if (!input.coverImage) badRequest('发布前请上传封面图')
    const hasText = input.content.replace(/<[^>]*>/g, '').trim().length > 0
    const hasImage = /<img\s/i.test(input.content)
    if (!hasText && !hasImage) badRequest('发布前请填写正文')
  }
}

/**
 * 轮播业务规则：
 * - 关联攻略只允许选「已发布」的攻略；
 * - 外链只允许 http/https；
 * - 轮播文案不落库，由前端读取关联攻略标题渲染（改标题即改文案）。
 */
export class PromoBannerService {
  async listPublic(): Promise<PromoBannerListRow[]> {
    return listPublicBanners()
  }

  async listAdmin(): Promise<PromoBannerListRow[]> {
    return listAdminBanners()
  }

  async create(raw: Record<string, unknown>, adminName: string): Promise<PromoBannerRow> {
    const input = await this.buildInput(raw, adminName)
    return insertPromoBanner(newId('bn'), input, adminName)
  }

  async update(id: string, raw: Record<string, unknown>, adminName: string): Promise<PromoBannerRow> {
    const current = await findBannerById(id)
    if (!current) notFound('轮播不存在')

    const merged = await this.buildInput(
      {
        title: raw.title !== undefined ? raw.title : current.title,
        imageUrl: raw.imageUrl !== undefined ? raw.imageUrl : current.imageUrl,
        linkType: raw.linkType !== undefined ? raw.linkType : current.linkType,
        materialId: raw.materialId !== undefined ? raw.materialId : current.materialId,
        linkUrl: raw.linkUrl !== undefined ? raw.linkUrl : current.linkUrl,
        sort: raw.sort !== undefined ? raw.sort : current.sort,
        status: raw.status !== undefined ? raw.status : current.status,
        startAt: raw.startAt !== undefined ? raw.startAt : current.startAt,
        endAt: raw.endAt !== undefined ? raw.endAt : current.endAt,
      },
      adminName
    )

    const updated = await updatePromoBanner(id, merged)
    if (!updated) notFound('轮播不存在')
    return updated
  }

  async setStatus(id: string, status: unknown, adminName: string): Promise<PromoBannerRow> {
    if (status !== 'draft' && status !== 'published') badRequest('状态只能切换为草稿或发布')
    const current = await findBannerById(id)
    if (!current) notFound('轮播不存在')
    if (status === 'published') await this.assertLinkTarget(current)

    const updated = await updatePromoBanner(id, { status, updatedBy: adminName })
    if (!updated) notFound('轮播不存在')
    return updated
  }

  async archive(id: string): Promise<void> {
    const current = await findBannerById(id)
    if (!current) notFound('轮播不存在')
    await archivePromoBanner(id)
  }

  private async buildInput(raw: Record<string, unknown>, adminName: string): Promise<PromoBannerInput> {
    const linkType = this.readLinkType(raw.linkType)
    const materialId = readText(raw.materialId, '关联攻略', 64) || null
    const linkUrl = readText(raw.linkUrl, '外链地址', 1000)

    const input: PromoBannerInput = {
      title: readText(raw.title, '备注', 200),
      imageUrl: readText(raw.imageUrl, '轮播图', 1000),
      linkType,
      materialId: linkType === 'material' ? materialId : null,
      linkUrl: linkType === 'url' ? linkUrl : '',
      sort: readSort(raw.sort),
      status: readStatus(raw.status, 'draft'),
      startAt: readDateTime(raw.startAt, '开始时间'),
      endAt: readDateTime(raw.endAt, '结束时间'),
      updatedBy: adminName,
    }

    if (!input.imageUrl) badRequest('请先上传轮播图')
    if (linkType === 'material' && !input.materialId) badRequest('请选择要关联的攻略')
    if (linkType === 'url' && !/^https?:\/\//i.test(input.linkUrl)) badRequest('外链必须以 http:// 或 https:// 开头')

    if (input.status === 'published') {
      await this.assertLinkTarget(input)
    }
    return input
  }

  /** 上线时校验关联攻略仍然可发布：草稿/归档的攻略不能挂到已上线轮播上 */
  private async assertLinkTarget(input: { linkType: PromoBannerLinkType; materialId: string | null }): Promise<void> {
    if (input.linkType !== 'material') return
    if (!input.materialId) badRequest('请选择要关联的攻略')
    const material = await findMaterialById(input.materialId)
    if (!material) badRequest('关联的攻略不存在')
    if (material.status !== 'published') badRequest('只能关联已发布的攻略')
  }

  private readLinkType(value: unknown): PromoBannerLinkType {
    if (value === undefined || value === null || value === '') return 'none'
    if (typeof value !== 'string' || !BANNER_LINK_TYPES.includes(value as PromoBannerLinkType)) {
      badRequest('跳转类型取值不正确')
    }
    return value as PromoBannerLinkType
  }
}

export const promoMaterialService = new PromoMaterialService()
export const promoBannerService = new PromoBannerService()
