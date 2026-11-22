import { query, queryOne } from '../db.js'
import type { PromoStatus } from './promoMaterial.js'

/**
 * 首页轮播位持久化。
 * 公开查询同时校验「轮播自身可见」与「关联攻略可见」：
 * 攻略下线后，指向它的轮播自动不再返回，不需要运营再点一次下线。
 */
export type PromoBannerLinkType = 'none' | 'material' | 'url' | 'feedback'

export interface PromoBannerRow {
  id: string
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  sort: number
  status: PromoStatus
  startAt: string | null
  endAt: string | null
  createdBy: string
  updatedBy: string
  createdAt: string
  updatedAt: string
}

export interface PromoBannerListRow extends PromoBannerRow {
  materialTitle: string
  materialStatus: PromoStatus | null
}

export interface PromoBannerInput {
  title: string
  imageUrl: string
  linkType: PromoBannerLinkType
  materialId: string | null
  linkUrl: string
  sort: number
  status: PromoStatus
  startAt: string | null
  endAt: string | null
  updatedBy: string
}

const BANNER_COLUMNS =
  'id, title, imageUrl, linkType, materialId, linkUrl, sort, status, startAt, endAt, createdBy, updatedBy, createdAt, updatedAt'

/** 联表查询必须带表前缀，否则 id 与 promo_materials.id 冲突 */
const BANNER_JOINED_COLUMNS = BANNER_COLUMNS.split(', ')
  .map((column) => `promo_banners.${column}`)
  .join(', ')

const BANNER_VISIBILITY =
  "promo_banners.status = 'published' AND (promo_banners.startAt IS NULL OR promo_banners.startAt <= NOW()) AND (promo_banners.endAt IS NULL OR promo_banners.endAt >= NOW())"

/** 关联攻略必须同样可见：攻略下线 → 轮播自动隐藏 */
const MATERIAL_VISIBILITY =
  "m.status = 'published' AND (m.publishAt IS NULL OR m.publishAt <= NOW()) AND (m.endAt IS NULL OR m.endAt >= NOW())"

/** 公开轮播列表（已按 sort 升序），只返回可见轮播 */
export async function listPublicBanners(): Promise<PromoBannerListRow[]> {
  const rows = (await query(
    `SELECT ${BANNER_JOINED_COLUMNS}, m.title AS materialTitle, m.status AS materialStatus
       FROM promo_banners
       LEFT JOIN promo_materials m ON m.id = promo_banners.materialId
      WHERE ${BANNER_VISIBILITY}
        AND (
          promo_banners.linkType <> 'material'
          OR (m.id IS NOT NULL AND ${MATERIAL_VISIBILITY})
        )
      ORDER BY promo_banners.sort ASC, promo_banners.createdAt ASC`
  )) as PromoBannerListRow[]
  return rows.map(normalizeRow)
}

/** 管理端轮播列表：不过滤可见性，带关联攻略标题与状态 */
export async function listAdminBanners(): Promise<PromoBannerListRow[]> {
  const rows = (await query(
    `SELECT ${BANNER_JOINED_COLUMNS}, m.title AS materialTitle, m.status AS materialStatus
       FROM promo_banners
       LEFT JOIN promo_materials m ON m.id = promo_banners.materialId
      ORDER BY promo_banners.sort ASC, promo_banners.createdAt ASC`
  )) as PromoBannerListRow[]
  return rows.map(normalizeRow)
}

export async function findBannerById(id: string): Promise<PromoBannerRow | null> {
  const row = (await queryOne(`SELECT ${BANNER_COLUMNS} FROM promo_banners WHERE id = ?`, [id])) as
    | PromoBannerRow
    | null
  return row ? normalizeRow(row) : null
}

export async function insertPromoBanner(
  id: string,
  input: PromoBannerInput,
  createdBy: string
): Promise<PromoBannerRow> {
  await query(
    `INSERT INTO promo_banners
       (id, title, imageUrl, linkType, materialId, linkUrl, sort, status, startAt, endAt, createdBy, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      id,
      input.title,
      input.imageUrl,
      input.linkType,
      input.materialId,
      input.linkUrl,
      input.sort,
      input.status,
      input.startAt,
      input.endAt,
      createdBy,
      input.updatedBy,
    ]
  )
  const created = await findBannerById(id)
  if (!created) throw new Error('轮播创建后读取失败')
  return created
}

export async function updatePromoBanner(
  id: string,
  patch: Partial<PromoBannerInput>
): Promise<PromoBannerRow | null> {
  const allowed: (keyof PromoBannerInput)[] = [
    'title',
    'imageUrl',
    'linkType',
    'materialId',
    'linkUrl',
    'sort',
    'status',
    'startAt',
    'endAt',
    'updatedBy',
  ]
  const sets: string[] = []
  const values: unknown[] = []

  for (const key of allowed) {
    if (patch[key] === undefined) continue
    sets.push(`${key} = ?`)
    values.push(patch[key])
  }

  if (sets.length === 0) {
    return findBannerById(id)
  }

  sets.push('updatedAt = NOW()')
  values.push(id)
  await query(`UPDATE promo_banners SET ${sets.join(', ')} WHERE id = ?`, values)
  return findBannerById(id)
}

export async function archivePromoBanner(id: string): Promise<boolean> {
  const result = (await query(
    "UPDATE promo_banners SET status = 'archived', updatedAt = NOW() WHERE id = ? AND status <> 'archived'",
    [id]
  )) as unknown as { affectedRows?: number }
  return (result?.affectedRows ?? 0) > 0
}

function normalizeRow<T extends PromoBannerRow | PromoBannerListRow>(row: T): T {
  return {
    ...row,
    sort: Number(row.sort) || 0,
    materialId: row.materialId || null,
    linkType: (row.linkType || 'none') as PromoBannerLinkType,
  }
}
