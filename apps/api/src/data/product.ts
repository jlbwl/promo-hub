
import logger from '../utils/logger.js'
import { getErrorMessage } from '@promo/shared'
import type { Product, ProductOption } from '@promo/shared'
import { query, queryOne } from '../db.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { deserialize, serialize, formatMySQLDateTime, columnExists } from './utils.js'
import { stockFromRow } from '../utils/stock.js'
import { likeContains, matchesKeyword, negatedFormOf } from '../utils/like.js'
import { isSaleOrderStatus } from '../utils/orderSales.js'
import { readYuan, toCents } from '../utils/moneyDualWrite.js'
import { hasProductTeamScopeColumn } from './productTeamScope.js'
import { removeQueueItemsByProductId } from './orderQueue.js'

// products 表原始行结构：价格/库存列可能返回字符串，requireName/requirePhone 以 0/1 存储，
// images/options 为 JSON 序列化字符串（读取后经 deserialize 还原）
type ProductRow = Omit<Product, 'price' | 'originalPrice' | 'prepayRatio' | 'stock' | 'images' | 'options' | 'requireName' | 'requirePhone' | 'channelPrice'> & {
  price?: number | string | null
  priceCents?: number | string | null
  channelPrice?: number | string | null
  channelPriceCents?: number | string | null
  originalPrice?: number | string | null
  prepayRatio?: number | string | null
  stock?: number | string | null
  images?: string | null
  options?: string | null
  requireName?: number | boolean | null
  requirePhone?: number | boolean | null
}

/**
 * 渠道价读取：分优先、缺分回退元；两者都缺失返回 null。
 * 返回 null 表示「历史产品未落渠道价」，结算侧按放单价处理（差价 0），不能用 0 兜底。
 */
function readNullableYuan(cents: unknown, yuan: unknown): number | null {
  if (cents !== null && cents !== undefined && cents !== '') {
    const value = Number(cents)
    if (Number.isFinite(value)) return value / 100
  }
  if (yuan === null || yuan === undefined || yuan === '') return null
  const value = Number(yuan)
  return Number.isFinite(value) ? value : null
}

/** 同链接冲突校验用的已上架产品行（已解析价格与选项） */
export interface PublishedProductLinkRow {
  id: string
  title: string
  managerId: string
  managerName: string
  price: number
  options: ProductOption[]
}

/** DECIMAL 列在 mysql2 下返回字符串；空值统一为 null，0 原样保留 */
function dbPrepayRatio(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const ratio = Number(value)
  return Number.isFinite(ratio) ? ratio : null
}

export async function readProducts(): Promise<Product[]> {
  const rows = (await query('SELECT * FROM products ORDER BY createdAt DESC')) as ProductRow[]
  return rows.map(row => ({
    ...row,
    price: readYuan(row.priceCents, row.price),
    channelPrice: readNullableYuan(row.channelPriceCents, row.channelPrice),
    originalPrice: Number(row.originalPrice) || 0,
    prepayRatio: dbPrepayRatio(row.prepayRatio),
    stock: stockFromRow(row.stock),
    requireName: Boolean(Number(row.requireName)),
    requirePhone: Boolean(Number(row.requirePhone)),
    images: deserialize<string>(row.images),
    options: deserialize<ProductOption>(row.options),
  }))
}

export async function readProduct(id: string): Promise<Product | null> {
  const row = (await queryOne('SELECT * FROM products WHERE id = ?', [id])) as ProductRow | null
  if (!row) return null
  return {
    ...row,
    price: readYuan(row.priceCents, row.price),
    channelPrice: readNullableYuan(row.channelPriceCents, row.channelPrice),
    originalPrice: Number(row.originalPrice) || 0,
    prepayRatio: dbPrepayRatio(row.prepayRatio),
    stock: stockFromRow(row.stock),
    requireName: Boolean(Number(row.requireName)),
    requirePhone: Boolean(Number(row.requirePhone)),
    images: deserialize<string>(row.images),
    options: deserialize<ProductOption>(row.options),
  }
}

export async function writeProducts(products: Product[]): Promise<void> {
  const hasCategoryId = await columnExists('products', 'categoryId')
  const hasCategoryNameSnapshot = await columnExists('products', 'categoryNameSnapshot')

  for (const p of products) {
    const existing = await queryOne('SELECT id FROM products WHERE id = ?', [p.id])
    if (existing) {
      let updateColumns = [
        'title=?', 'description=?', 'coverImage=?', 'images=?', 'price=?', 'priceCents=?',
        'channelPrice=?', 'channelPriceCents=?',
        'originalPrice=?', 'prepayRatio=?', 'category=?', 'status=?', 'managerId=?', 'stock=?',
        'options=?', 'publishedBy=?', 'publishedAt=?', 'offlineReason=?',
        'offlineAt=?', 'requireName=?', 'requirePhone=?', 'updatedAt=NOW()'
      ]
      let updateValues: (string | number | null)[] = [
        p.title || '', p.description || '', p.coverImage || '', serialize(p.images),
        p.price || 0, toCents(p.price), p.channelPrice ?? null, toCents(p.channelPrice),
        p.originalPrice || 0, dbPrepayRatio(p.prepayRatio), p.category || '', p.status || 'draft',
        p.managerId || '', p.stock ?? -1, serialize(p.options), p.publishedBy || '',
        formatMySQLDateTime(p.publishedAt), p.offlineReason || '', formatMySQLDateTime(p.offlineAt),
        p.requireName ? 1 : 0, p.requirePhone ? 1 : 0, p.id
      ]

      if (hasCategoryId) {
        updateColumns.push('categoryId=?')
        updateValues.splice(updateValues.length - 1, 0, p.categoryId || '')
      }
      if (hasCategoryNameSnapshot) {
        updateColumns.push('categoryNameSnapshot=?')
        updateValues.splice(updateValues.length - 1, 0, p.categoryNameSnapshot || '')
      }

      await query(
        `UPDATE products SET ${updateColumns.join(', ')} WHERE id=?`,
        updateValues
      )
    } else {
      let insertColumns = [
        'id', 'title', 'description', 'coverImage', 'images', 'price', 'priceCents',
        'channelPrice', 'channelPriceCents', 'originalPrice',
        'prepayRatio', 'category', 'status', 'managerId', 'stock', 'options', 'publishedBy',
        'publishedAt', 'offlineReason', 'offlineAt', 'requireName', 'requirePhone', 'createdAt'
      ]
      let insertValues: (string | number | null)[] = [
        p.id, p.title || '', p.description || '', p.coverImage || '', serialize(p.images),
        p.price || 0, toCents(p.price), p.channelPrice ?? null, toCents(p.channelPrice),
        p.originalPrice || 0, dbPrepayRatio(p.prepayRatio), p.category || '', p.status || 'draft',
        p.managerId || '', p.stock ?? -1, serialize(p.options), p.publishedBy || '',
        formatMySQLDateTime(p.publishedAt), p.offlineReason || '', formatMySQLDateTime(p.offlineAt),
        p.requireName ? 1 : 0, p.requirePhone ? 1 : 0
      ]
      let placeholders = Array<string>(insertValues.length).fill('?')
      placeholders.push('NOW()')

      if (hasCategoryId) {
        insertColumns.push('categoryId')
        insertValues.push(p.categoryId || '')
        placeholders.push('?')
      }
      if (hasCategoryNameSnapshot) {
        insertColumns.push('categoryNameSnapshot')
        insertValues.push(p.categoryNameSnapshot || '')
        placeholders.push('?')
      }

      await query(
        `INSERT INTO products (${insertColumns.join(', ')}) VALUES (${placeholders.join(', ')})`,
        insertValues
      )
    }
  }
}

export async function insertProduct(p: Product): Promise<void> {
  const hasCategoryId = await columnExists('products', 'categoryId')
  const hasCategoryNameSnapshot = await columnExists('products', 'categoryNameSnapshot')
  // 团队放单配额依赖 ownerType 生成列 publisherSlot；未迁移环境不写该列，建品行为与升级前一致
  const hasOwnerType = await columnExists('products', 'ownerType')

  const columns: string[] = ['id', 'title', 'description', 'coverImage', 'images', 'price', 'priceCents', 'channelPrice', 'channelPriceCents', 'originalPrice', 'prepayRatio', 'category']
  const values: (string | number | null)[] = [
    p.id,
    p.title || '',
    p.description || '',
    p.coverImage || '',
    serialize(p.images),
    p.price || 0,
    toCents(p.price),
    p.channelPrice ?? null,
    toCents(p.channelPrice),
    p.originalPrice || 0,
    dbPrepayRatio(p.prepayRatio),
    p.category || ''
  ]

  if (hasCategoryId) {
    columns.push('categoryId')
    values.push(p.categoryId || '')
  }
  if (hasCategoryNameSnapshot) {
    columns.push('categoryNameSnapshot')
    values.push(p.categoryNameSnapshot || '')
  }
  if (hasOwnerType) {
    columns.push('ownerType')
    values.push(p.ownerType === 'publisher' ? 'publisher' : 'manager')
  }

  const productStatus = p.status || 'published'
  const publishedAtValue = (productStatus === 'published' && p.publishedAt) ? formatMySQLDateTime(p.publishedAt) : null

  columns.push('status', 'managerId', 'stock', 'options', 'publishedBy', 'publishedAt', 'requireName', 'requirePhone', 'createdAt')
  values.push(
    productStatus,
    p.managerId || '',
    p.stock ?? -1,
    serialize(p.options),
    p.publishedBy || '',
    publishedAtValue,
    p.requireName ? 1 : 0,
    p.requirePhone ? 1 : 0,
  )

  const placeholders = values.map(() => '?')
  placeholders.push('NOW()')

  if (columns.length !== placeholders.length) {
    throw new Error('Database insert field mismatch')
  }

  const sqlQuery = `INSERT INTO products (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`
  await query(sqlQuery, values)
}

/**
 * products 表允许动态 UPDATE 的字段白名单（与 writeProducts 全量更新列保持一致）。
 * 防止调用方意外传入任意 key 拼接进 SQL（mass assignment / SQL 注入纵深防御）。
 */
const PRODUCT_MUTABLE_FIELDS = new Set([
  'title', 'description', 'coverImage', 'images', 'price', 'channelPrice', 'originalPrice', 'prepayRatio',
  'category', 'categoryId', 'categoryNameSnapshot', 'status', 'managerId',
  'stock', 'options', 'publishedBy', 'publishedAt', 'offlineReason', 'offlineAt',
  'requireName', 'requirePhone',
])

export async function updateProduct(id: string, fields: object): Promise<void> {
  const hasCategoryId = await columnExists('products', 'categoryId')
  const hasCategoryNameSnapshot = await columnExists('products', 'categoryNameSnapshot')

  const sets: string[] = []
  const values: unknown[] = []
  for (const [key, val] of Object.entries(fields as Record<string, unknown>)) {
    if (key === 'id' || key === 'updatedAt' || !PRODUCT_MUTABLE_FIELDS.has(key)) continue
    if (key === 'categoryId' && !hasCategoryId) continue
    if (key === 'categoryNameSnapshot' && !hasCategoryNameSnapshot) continue

    sets.push(`${key} = ?`)
    if (key === 'price') {
      values.push(val ?? '')
      sets.push('priceCents = ?')
      values.push(toCents(val))
      continue
    }
    if (key === 'channelPrice') {
      // 渠道价缺失必须写 NULL（= 历史产品未落渠道价），不能用 0 兜底
      values.push(val ?? null)
      sets.push('channelPriceCents = ?')
      values.push(toCents(val))
      continue
    }
    if (key === 'images' || key === 'options') {
      values.push(serialize(val))
    } else if (key === 'publishedAt' || key === 'offlineAt') {
      values.push(formatMySQLDateTime(val as string | null | undefined))
    } else if (key === 'prepayRatio') {
      // DECIMAL 列不能写空串；null 表示不预付，0 必须保留
      values.push(dbPrepayRatio(val))
    } else if (typeof val === 'boolean' || key === 'requireName' || key === 'requirePhone') {
      values.push(val ? 1 : 0)
    } else {
      values.push(val ?? '')
    }
  }
  if (sets.length === 0) return
  sets.push('updatedAt = NOW()')
  values.push(id)
  await query(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`, values)

  // 下架出口：产品一旦离开「已上架」状态，就从所有用户的待做队列里移除，
  // 避免队列里残留做不了单的死条目（读取时另有 pruneUnavailableQueueItems 兜底）
  const nextStatus = (fields as Record<string, unknown>).status
  if (nextStatus !== undefined && String(nextStatus).toLowerCase().trim() !== 'published') {
    await removeQueueItemsByProductId(id)
  }
}

/**
 * 已上架产品的做单链接清单（同链接冲突校验专用）。
 *
 * 只取「已上架」产品：草稿、已下架、管理员下架都不占用做单链接。
 * 附带渠道经理名称，供冲突提示与强制下架原因直接展示，避免逐条再查。
 */
export async function readPublishedProductsForLinkCheck(
  excludeProductId?: string
): Promise<PublishedProductLinkRow[]> {
  const conditions = ["p.status = 'published'", 'p.options IS NOT NULL']
  const values: unknown[] = []
  if (excludeProductId) {
    conditions.push('p.id <> ?')
    values.push(excludeProductId)
  }

  const rows = (await query(
    `SELECT p.id, p.title, p.managerId, p.price, p.priceCents, p.options, m.name AS managerName
       FROM products p
       LEFT JOIN managers m ON m.id = p.managerId
      WHERE ${conditions.join(' AND ')}`,
    values
  )) as Array<{
    id: string
    title?: string | null
    managerId?: string | null
    price?: number | string | null
    priceCents?: number | string | null
    options?: string | ProductOption[] | null
    managerName?: string | null
  }>

  return rows.map((row) => ({
    id: row.id,
    title: row.title || '',
    managerId: row.managerId || '',
    managerName: row.managerName || '',
    price: readYuan(row.priceCents, row.price),
    options: deserialize<ProductOption>(row.options),
  }))
}

export async function deleteProduct(id: string): Promise<void> {
  // 订单资源分配明细先清理，避免产品物理删除后留下孤儿行；迁移未上线时忽略该错误
  try {
    await query('DELETE FROM product_team_scopes WHERE productId = ?', [id])
  } catch (error) {
    logger.warn('[产品删除] 清理订单资源分配明细失败，按未迁移处理', {
      productId: id,
      error: getErrorMessage(error),
    })
  }
  await query('DELETE FROM products WHERE id = ?', [id])
}

/**
 * 库存增减（SQL 表达式原子自增，避免读-改-写竞态）
 */
export async function incrementProductStock(id: string, delta: number): Promise<void> {
  await query('UPDATE products SET stock = COALESCE(stock, 0) + ?, updatedAt = NOW() WHERE id = ?', [delta, id])
}

export async function getProductsPaginated(params: {
  managerId?: string
  category?: string
  categories?: string[]
  status?: string
  page?: number
  pageSize?: number
  keyword?: string
  adminMode?: boolean
  /**
   * 用户端团队可见性过滤（比较键，归一化 + 小写）。
   * 传入时只返回「全部团队可见」或「指定团队里含该团队」的产品；
   * 后台（管理员 / 经理）不传，保持可见全部。
   */
  teamKey?: string
}): Promise<{ list: (Product & { sales: number })[]; total: number }> {
  try {
    const whereConditions: string[] = []
    const values: unknown[] = []

    const hasManagerId = params.managerId !== undefined && params.managerId !== null && params.managerId !== ''
    const isAdminMode = params.adminMode === true
    
    if (hasManagerId) {
      whereConditions.push('managerId = ?')
      values.push(params.managerId)
    } else if (!isAdminMode) {
      whereConditions.push('(managerId IS NOT NULL AND managerId != "")')
    }

    if (params.categories && params.categories.length > 0) {
      const placeholders = params.categories.map(() => '?').join(',')
      whereConditions.push(`category IN (${placeholders})`)
      values.push(...params.categories)
    } else if (params.categories && params.categories.length === 0) {
      // 归并分类组暂无对应二级分类时，返回空结果而非全量
      whereConditions.push('0 = 1')
    } else if (params.category && params.category !== '0') {
      if (params.category === 'uncategorized') {
        whereConditions.push('(category IS NULL OR category = "" OR categoryId IS NULL OR categoryId = "")')
      } else {
        whereConditions.push('category = ?')
        values.push(params.category)
      }
    }

    if (params.status) {
      const normalizedStatus = params.status.toLowerCase().trim()
      whereConditions.push('status = ?')
      values.push(normalizedStatus)
    } else if (!hasManagerId) {
      whereConditions.push('status = "published"')
    }

    if (params.keyword) {
      const like = likeContains(params.keyword)
      // 「限三」不命中「不限三」：先剔除「不 + 关键词」的否定写法再做包含匹配；
      // 关键词本身以「不」开头（如「不限三」）时退化为普通包含匹配。
      const negated = negatedFormOf(params.keyword)
      if (negated) {
        whereConditions.push(
          "(REPLACE(title, ?, '') LIKE ? ESCAPE '!' OR REPLACE(description, ?, '') LIKE ? ESCAPE '!')"
        )
        values.push(negated, like, negated, like)
      } else {
        whereConditions.push("(title LIKE ? ESCAPE '!' OR description LIKE ? ESCAPE '!')")
        values.push(like, like)
      }
    }

    // 用户端团队可见性：全部团队可见（默认/存量）或指定团队集合里含当前团队才可见。
    // 未迁移（列不存在）时按全部可见兜底，避免代码先于迁移上线导致产品大厅空白。
    if (params.teamKey !== undefined && (await hasProductTeamScopeColumn())) {
      whereConditions.push(
        `(COALESCE(teamScope, 'all') <> 'specified' OR EXISTS (
           SELECT 1 FROM product_team_scopes pts
            WHERE pts.productId = products.id AND pts.teamKey = ?
         ))`
      )
      values.push(params.teamKey)
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : ''

    const countResult = (await queryOne(`SELECT COUNT(1) as total FROM products ${whereClause}`, values)) as { total?: number | string } | null
    const total = Number(countResult?.total) || 0

    const page = parsePage(params.page)
    const pageSize = parsePageSize(params.pageSize)
    const offset = (page - 1) * pageSize

    // 经理端产品管理：已发布优先，同一状态内按最后编辑时间倒序；
    // 其余状态按「草稿 → 已下架 → 被管理员下架」归置，未知状态排在最后
    const managerOrderBy = `CASE status
      WHEN 'published' THEN 0
      WHEN 'draft' THEN 1
      WHEN 'offline' THEN 2
      WHEN 'admin_offline' THEN 3
      ELSE 4 END ASC, updatedAt DESC, id DESC`
    const orderBy = hasManagerId ? managerOrderBy : 'COALESCE(publishedAt, createdAt) DESC'

    const sql = `SELECT * FROM products ${whereClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
    const allValues = [...values, pageSize, offset]

    const products = (await query(sql, allValues)) as ProductRow[]

    const productIds = products.map(p => p.id)
    let salesMap = new Map<string, number>()
    if (productIds.length > 0) {
      const placeholders = productIds.map(() => '?').join(',')
      const salesResult = (await query(
        `SELECT productId, COUNT(1) as salesCount FROM orders
         WHERE deleted = 0 AND status IN ('approved','pending_payment','settled') AND productId IN (${placeholders})
         GROUP BY productId`,
        productIds
      )) as { productId: string; salesCount?: number | string }[]
      salesResult.forEach(item => {
        salesMap.set(item.productId, Number(item.salesCount) || 0)
      })
    }

    return {
      list: products.map(product => ({
        ...product,
        price: readYuan(product.priceCents, product.price),
        channelPrice: readNullableYuan(product.channelPriceCents, product.channelPrice),
        originalPrice: Number(product.originalPrice) || 0,
        prepayRatio: dbPrepayRatio(product.prepayRatio),
        stock: stockFromRow(product.stock),
        requireName: Boolean(Number(product.requireName)),
        requirePhone: Boolean(Number(product.requirePhone)),
        images: deserialize<string>(product.images),
        options: deserialize<ProductOption>(product.options),
        sales: salesMap.get(product.id) || 0,
      })),
      total,
    }
  } catch (error) {
    // 生产环境禁止静默降级：DB 故障直接抛错返回 5xx，
    // 避免接口照常 200 返回陈旧数据、故障被掩盖且监控无法告警。
    // 非生产环境保留 data-memory 降级（本地开发无 MySQL 可用），口径与 db.ts 的 isDev 一致。
    const isDev = process.env.NODE_ENV !== 'production'
    logger.error('[产品查询] 数据库错误:', {
      error: getErrorMessage(error),
      fallback: isDev ? 'memory' : 'disabled_prod',
    })
    if (!isDev) {
      throw error
    }

    try {
      const { readProducts, readOrders } = await import('../data-memory.js')
      let products = await readProducts()
      
      if (params.categories && params.categories.length > 0) {
        products = products.filter(p => params.categories!.includes(p.category))
      } else if (params.categories && params.categories.length === 0) {
        products = []
      } else if (params.category && params.category !== '0') {
        products = products.filter(p => p.category === params.category)
      }
      if (params.status) {
        products = products.filter(p => p.status === params.status)
      } else if (!params.managerId) {
        products = products.filter(p => p.status === 'published')
      }
      if (params.keyword) {
        const keyword = params.keyword
        // 与 SQL 侧同口径：剔除否定写法后匹配，「限三」不命中「不限三」
        products = products.filter(p =>
          matchesKeyword(p.title, keyword) ||
          matchesKeyword(p.description, keyword)
        )
      }
      // teamKey 不做过滤：文件存储里的产品不含订单资源分配信息，
      // 该降级仅用于本地无 MySQL 的开发环境，生产环境 DB 故障直接 5xx（见上方 isDev 分支）。

      const orders = await readOrders()
      const salesMap = new Map<string, number>()
      orders.filter(o => isSaleOrderStatus(o.status)).forEach(o => {
        const count = salesMap.get(o.productId) || 0
        salesMap.set(o.productId, count + 1)
      })

      // 降级到文件存储时保持与 SQL 一致的经理端排序
      if (params.managerId) {
        const statusRank: Record<string, number> = { published: 0, draft: 1, offline: 2, admin_offline: 3 }
        products.sort((a, b) => {
          const byStatus = (statusRank[a.status] ?? 4) - (statusRank[b.status] ?? 4)
          if (byStatus !== 0) return byStatus
          const byUpdatedAt = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
          if (byUpdatedAt !== 0) return byUpdatedAt
          return String(b.id || '').localeCompare(String(a.id || ''))
        })
      }

      const total = products.length
      const page = parsePage(params.page)
      const pageSize = parsePageSize(params.pageSize)
      const offset = (page - 1) * pageSize
      products = products.slice(offset, offset + pageSize)

      return {
        list: products.map(product => ({
          ...product,
          price: readYuan((product as ProductRow).priceCents, product.price),
          channelPrice: readNullableYuan((product as ProductRow).channelPriceCents, (product as ProductRow).channelPrice),
          originalPrice: Number(product.originalPrice) || 0,
          stock: stockFromRow(product.stock),
          requireName: Boolean(Number(product.requireName)),
          requirePhone: Boolean(Number(product.requirePhone)),
          images: product.images || [],
          options: product.options || [],
          sales: salesMap.get(product.id) || 0,
        })),
        total,
      }
    } catch (fallbackError) {
      logger.error('[产品查询] 文件存储也失败:', { error: getErrorMessage(fallbackError) })
      throw new Error('获取产品列表失败')
    }
  }
}
