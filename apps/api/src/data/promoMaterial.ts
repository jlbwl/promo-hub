import { query, queryOne } from '../db.js'

/**
 * 攻略内容持久化。
 * 所有对外查询在 SQL 层完成可见性过滤（状态 + 生效时间），避免控制器各处分叉判断。
 */
export type PromoStatus = 'draft' | 'published' | 'archived'
export type PromoContentFormat = 'rich_text' | 'images'

export interface PromoMaterialRow {
  id: string
  title: string
  summary: string
  coverImage: string
  content: string
  contentFormat: PromoContentFormat
  sort: number
  status: PromoStatus
  publishAt: string | null
  endAt: string | null
  createdBy: string
  updatedBy: string
  createdAt: string
  updatedAt: string
}

/** 列表行：不返回正文，附带被多少张轮播引用 */
export interface PromoMaterialListRow extends Omit<PromoMaterialRow, 'content'> {
  bannerRefCount: number
}

/** 攻略可见性条件（与 db 会话时区 +08:00 对齐，直接用 NOW() 比较） */
const PUBLIC_VISIBILITY =
  "status = 'published' AND (publishAt IS NULL OR publishAt <= NOW()) AND (endAt IS NULL OR endAt >= NOW())"

const MATERIAL_COLUMNS =
  'id, title, summary, coverImage, content, contentFormat, sort, status, publishAt, endAt, createdBy, updatedBy, createdAt, updatedAt'

const MATERIAL_LIST_COLUMNS =
  'id, title, summary, coverImage, contentFormat, sort, status, publishAt, endAt, createdBy, updatedBy, createdAt, updatedAt'

export interface PromoMaterialListParams {
  keyword?: string
  status?: PromoStatus | 'all'
  page: number
  pageSize: number
}

export interface PromoMaterialInput {
  title: string
  summary: string
  coverImage: string
  content: string
  contentFormat: PromoContentFormat
  sort: number
  status: PromoStatus
  publishAt: string | null
  endAt: string | null
  updatedBy: string
}

/** 公开攻略列表（不含正文） */
export async function listPublicMaterials(): Promise<PromoMaterialListRow[]> {
  const rows = (await query(
    `SELECT ${MATERIAL_LIST_COLUMNS}, 0 AS bannerRefCount
       FROM promo_materials
      WHERE ${PUBLIC_VISIBILITY}
      ORDER BY sort ASC, createdAt DESC`
  )) as PromoMaterialListRow[]
  return rows.map(normalizeListRow)
}

/** 公开攻略详情：未发布 / 未生效 / 已归档一律视为不存在 */
export async function findPublicMaterialById(id: string): Promise<PromoMaterialRow | null> {
  const row = (await queryOne(
    `SELECT ${MATERIAL_COLUMNS} FROM promo_materials WHERE id = ? AND ${PUBLIC_VISIBILITY}`,
    [id]
  )) as PromoMaterialRow | null
  return row ? normalizeRow(row) : null
}

/** 管理端任何状态的详情（草稿预览也用这个） */
export async function findMaterialById(id: string): Promise<PromoMaterialRow | null> {
  const row = (await queryOne(
    `SELECT ${MATERIAL_COLUMNS} FROM promo_materials WHERE id = ?`,
    [id]
  )) as PromoMaterialRow | null
  return row ? normalizeRow(row) : null
}

/** 管理端列表：关键词 + 状态 + 分页 */
export async function listAdminMaterials(params: PromoMaterialListParams): Promise<PromoMaterialListRow[]> {
  const { where, values } = buildAdminWhere(params)
  const offset = (params.page - 1) * params.pageSize
  const rows = (await query(
    `SELECT ${MATERIAL_LIST_COLUMNS},
            (SELECT COUNT(*) FROM promo_banners b WHERE b.materialId = promo_materials.id) AS bannerRefCount
       FROM promo_materials
       ${where}
      ORDER BY sort ASC, createdAt DESC
      LIMIT ? OFFSET ?`,
    [...values, params.pageSize, offset]
  )) as PromoMaterialListRow[]
  return rows.map(normalizeListRow)
}

/** 管理端列表总数 */
export async function countAdminMaterials(
  params: Omit<PromoMaterialListParams, 'page' | 'pageSize'>
): Promise<number> {
  const { where, values } = buildAdminWhere(params)
  const row = (await queryOne(`SELECT COUNT(*) AS total FROM promo_materials ${where}`, values)) as
    | { total: number | string }
    | null
  return Number(row?.total) || 0
}

function buildAdminWhere(params: Omit<PromoMaterialListParams, 'page' | 'pageSize'>): {
  where: string
  values: unknown[]
} {
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.status && params.status !== 'all') {
    conditions.push('status = ?')
    values.push(params.status)
  }
  if (params.keyword && params.keyword.trim()) {
    conditions.push('title LIKE ?')
    values.push(`%${params.keyword.trim()}%`)
  }

  return {
    where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export async function insertPromoMaterial(
  id: string,
  input: PromoMaterialInput,
  createdBy: string
): Promise<PromoMaterialRow> {
  await query(
    `INSERT INTO promo_materials
       (id, title, summary, coverImage, content, contentFormat, sort, status, publishAt, endAt, createdBy, updatedBy, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      id,
      input.title,
      input.summary,
      input.coverImage,
      input.content,
      input.contentFormat,
      input.sort,
      input.status,
      input.publishAt,
      input.endAt,
      createdBy,
      input.updatedBy,
    ]
  )
  const created = await findMaterialById(id)
  if (!created) throw new Error('攻略创建后读取失败')
  return created
}

/** 更新：只接受白名单字段，未传的字段保持原值 */
export async function updatePromoMaterial(
  id: string,
  patch: Partial<PromoMaterialInput>
): Promise<PromoMaterialRow | null> {
  const allowed: (keyof PromoMaterialInput)[] = [
    'title',
    'summary',
    'coverImage',
    'content',
    'contentFormat',
    'sort',
    'status',
    'publishAt',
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
    return findMaterialById(id)
  }

  sets.push('updatedAt = NOW()')
  values.push(id)
  await query(`UPDATE promo_materials SET ${sets.join(', ')} WHERE id = ?`, values)
  return findMaterialById(id)
}

/** 归档（软删除） */
export async function archivePromoMaterial(id: string): Promise<boolean> {
  const result = (await query(
    "UPDATE promo_materials SET status = 'archived', updatedAt = NOW() WHERE id = ? AND status <> 'archived'",
    [id]
  )) as unknown as { affectedRows?: number }
  return (result?.affectedRows ?? 0) > 0
}

/** 已上线轮播对某攻略的引用数：归档前的阻断依据 */
export async function countPublishedBannersByMaterial(materialId: string): Promise<number> {
  const row = (await queryOne(
    "SELECT COUNT(*) AS total FROM promo_banners WHERE materialId = ? AND status = 'published'",
    [materialId]
  )) as { total: number | string } | null
  return Number(row?.total) || 0
}

function normalizeRow(row: PromoMaterialRow): PromoMaterialRow {
  return {
    ...row,
    sort: Number(row.sort) || 0,
    contentFormat: (row.contentFormat || 'rich_text') as PromoContentFormat,
  }
}

function normalizeListRow(row: PromoMaterialListRow): PromoMaterialListRow {
  return {
    ...row,
    sort: Number(row.sort) || 0,
    bannerRefCount: Number(row.bannerRefCount) || 0,
    contentFormat: (row.contentFormat || 'rich_text') as PromoContentFormat,
  }
}
