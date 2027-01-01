import { randomUUID } from 'node:crypto'
import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { likeContains } from '../utils/like.js'

/**
 * 商品上架审核工单持久化。
 *
 * 经理提交被管理员下架的商品时、AI 工作台生成 draft 产品时写入 pending 工单；
 * 管理员审核通过后商品转为 published，工单转为 approved；
 * 驳回则工单转 rejected，商品保持不可上架态（admin_offline）。
 */
export type ProductListingRequestStatus = 'pending' | 'approved' | 'rejected'

/** 工单来源：经理提交（含历史数据）/ AI 工作台生成草稿自动提交 */
/** 工单来源：manager=经理主动申请 / ai_workbench=AI 批量草稿 / publisher=团队放单强制审核 */
export type ProductListingRequestSource = 'manager' | 'ai_workbench' | 'publisher'

export interface ProductListingRequestRow {
  id: string
  productId: string
  productTitle: string
  managerId: string
  managerName: string
  status: ProductListingRequestStatus
  source: ProductListingRequestSource
  requestNote: string
  adminRemark: string
  handledBy: string
  handledAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ProductListingRequestInput {
  productId: string
  productTitle: string
  managerId: string
  managerName: string
  requestNote?: string
  source?: ProductListingRequestSource
}

export interface ProductListingRequestListParams {
  status?: ProductListingRequestStatus | 'all'
  keyword?: string
  page?: number
  pageSize?: number
}

const COLUMNS =
  'id, productId, productTitle, managerId, managerName, status, source, requestNote, adminRemark, handledBy, handledAt, createdAt, updatedAt'

export async function findProductListingRequestById(
  id: string
): Promise<ProductListingRequestRow | null> {
  return queryOne<ProductListingRequestRow>(
    `SELECT ${COLUMNS} FROM product_listing_requests WHERE id = ?`,
    [id]
  )
}

export async function findPendingListingRequestByProductId(
  productId: string
): Promise<ProductListingRequestRow | null> {
  return queryOne<ProductListingRequestRow>(
    `SELECT ${COLUMNS} FROM product_listing_requests WHERE productId = ? AND status = 'pending' ORDER BY createdAt DESC LIMIT 1`,
    [productId]
  )
}

/**
 * 提交上架审核：同一商品已有 pending 工单时只刷新快照，不重复生成通知。
 */
export async function upsertPendingListingRequest(
  input: ProductListingRequestInput
): Promise<ProductListingRequestRow> {
  const source: ProductListingRequestSource =
    input.source === 'ai_workbench'
      ? 'ai_workbench'
      : input.source === 'publisher'
        ? 'publisher'
        : 'manager'
  const existing = await findPendingListingRequestByProductId(input.productId)
  if (existing) {
    await query(
      `UPDATE product_listing_requests
          SET productTitle = ?, managerId = ?, managerName = ?, source = ?, requestNote = ?, updatedAt = NOW()
        WHERE id = ?`,
      [
        input.productTitle,
        input.managerId,
        input.managerName,
        source,
        input.requestNote || '',
        existing.id,
      ]
    )
    const updated = await findProductListingRequestById(existing.id)
    if (!updated) throw new Error('上架审核工单刷新后读取失败')
    return updated
  }

  const id = `plr_${Date.now()}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
  await query(
    `INSERT INTO product_listing_requests
       (id, productId, productTitle, managerId, managerName, status, source, requestNote, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NOW(), NOW())`,
    [
      id,
      input.productId,
      input.productTitle,
      input.managerId,
      input.managerName,
      source,
      input.requestNote || '',
    ]
  )
  const created = await findProductListingRequestById(id)
  if (!created) throw new Error('上架审核工单创建后读取失败')
  return created
}

function buildFilter(params: ProductListingRequestListParams): {
  where: string
  values: unknown[]
} {
  const conditions: string[] = []
  const values: unknown[] = []

  if (params.status && params.status !== 'all') {
    conditions.push('status = ?')
    values.push(params.status)
  }
  if (params.keyword) {
    conditions.push(
      "(productTitle LIKE ? ESCAPE '!' OR managerName LIKE ? ESCAPE '!' OR managerId LIKE ? ESCAPE '!')"
    )
    const kw = likeContains(params.keyword)
    values.push(kw, kw, kw)
  }

  return {
    where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
    values,
  }
}

export async function listProductListingRequests(
  params: ProductListingRequestListParams
): Promise<ProductListingRequestRow[]> {
  const { where, values } = buildFilter(params)
  const page = parsePage(params.page)
  const pageSize = parsePageSize(params.pageSize, 20)
  const offset = (page - 1) * pageSize

  return (await query(
    `SELECT ${COLUMNS} FROM product_listing_requests ${where} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`,
    [...values, pageSize, offset]
  )) as ProductListingRequestRow[]
}

export async function countProductListingRequests(
  params: ProductListingRequestListParams
): Promise<number> {
  const { where, values } = buildFilter(params)
  const row = await queryOne<{ count: number | string }>(
    `SELECT COUNT(1) AS count FROM product_listing_requests ${where}`,
    values
  )
  return Number(row?.count) || 0
}

export async function countPendingListingRequests(): Promise<number> {
  const row = await queryOne<{ count: number | string }>(
    "SELECT COUNT(1) AS count FROM product_listing_requests WHERE status = 'pending'"
  )
  return Number(row?.count) || 0
}

export async function reviewProductListingRequest(
  id: string,
  status: Extract<ProductListingRequestStatus, 'approved' | 'rejected'>,
  adminRemark: string,
  handledBy: string
): Promise<ProductListingRequestRow | null> {
  await query(
    `UPDATE product_listing_requests
        SET status = ?, adminRemark = ?, handledBy = ?, handledAt = NOW(), updatedAt = NOW()
      WHERE id = ?`,
    [status, adminRemark, handledBy, id]
  )
  return findProductListingRequestById(id)
}
