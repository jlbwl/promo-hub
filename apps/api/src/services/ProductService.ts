/**
 * ProductService - 产品业务逻辑层
 * 负责处理产品相关的所有业务逻辑，包括创建、更新、删除、查询等
 * 集成了Redis缓存以提升性能
 */
import { injectable, inject } from 'tsyringe'
import {
  readProduct,
  readProducts,
  readOrders,
  insertProduct,
  updateProduct,
  deleteProduct,
  getProductsPaginated,
  query,
  queryOne,
} from '../data/index.js'
import { deserialize } from '../data/utils.js'
import { CacheService, CacheKeys, CacheTTL, getCacheService as getGlobalCacheService } from './cache/index.js'
import { productListingRequestService } from './ProductListingRequestService.js'
import { productLinkConflictService } from './ProductLinkConflictService.js'
import { DatabaseService } from './DatabaseService.js'
import {
  ErrorCode,
  getErrorMessage,
  throwNotFound,
  throwBadRequest,
  throwForbidden,
  throwConflict,
  type Product,
  type ProductOption,
} from '@promo/shared'
import {
  MANAGER_WRITABLE_STATUSES,
  isValidProductStatus,
  validateProductFields,
} from '../utils/productFields.js'
import { normalizeStockInput } from '../utils/stock.js'
import { readYuan } from '../utils/moneyDualWrite.js'
import { PREPAY_RATIO_CAP, parsePrepayRatio } from '../utils/commissionSnapshot.js'
import { likeContains } from '../utils/like.js'
import { isSaleOrderStatus } from '../utils/orderSales.js'
import {
  isOptionQuotaOccupyingStatus,
  normalizeOptionLimitInput,
  parseOptionLimit,
} from '../utils/optionQuota.js'
import { formatBeijingDateTime } from '../utils/timezone.js'
import { optionsEqual } from '../utils/aiWorkbench/options.js'
import { env } from '../config/env.js'
import { pairFromChannelPriceCents, pairFromPriceCents, priceYuanToCents } from '../utils/channelPrice.js'
import {
  PUBLISHER_QUOTA_RACE_MESSAGE,
  assertPublisherNoUnsettledDue,
  assertPublisherProductQuota,
  isPublisherSlotConflict,
} from './PublisherQuota.js'

/** 携带做单量的产品（列表场景） */
export type ProductWithSales = Product & { sales: number }

/** 一键下架的单条失败明细：失败不影响其它产品 */
export interface ProductBatchOfflineFailure {
  productId: string
  productTitle: string
  reason: string
}

/** 一键下架结果：前端据此展示成功/失败数量 */
export interface ProductBatchOfflineResult {
  total: number
  successCount: number
  failureCount: number
  failures: ProductBatchOfflineFailure[]
}

/**
 * 渠道价 / 放单价 写入口径（唯一入口）。
 *
 * - 传 channelPrice：视为渠道价，放单价 = 渠道价 − 差价（手工录入、经理改价都走这条）；
 * - 只传 price：视为放单价，渠道价 = 放单价 + 差价（兼容未改造的旧客户端与 AI 工作台）；
 * - 都不传：返回 null，表示本次不动价格（也不动渠道价，历史产品继续按放单价结算）。
 *
 * 差价来自 CHANNEL_PRICE_DIFF，只在写入时参与推导；已落库的订单与快照各自固化两个价。
 */
function resolvePriceWrite(
  data: { channelPrice?: unknown; price?: unknown },
  diffCents: number
): { price: number; channelPrice: number } | null {
  const hasChannel = data.channelPrice !== undefined && data.channelPrice !== null && data.channelPrice !== ''
  const hasPrice = data.price !== undefined && data.price !== null && data.price !== ''

  const result = hasChannel
    ? (() => {
        const cents = priceYuanToCents(data.channelPrice)
        return cents === null
          ? ({ ok: false, reason: 'INVALID_CHANNEL_PRICE' } as const)
          : pairFromChannelPriceCents(cents, diffCents)
      })()
    : hasPrice
      ? (() => {
          const cents = priceYuanToCents(data.price)
          return cents === null ? ({ ok: false, reason: 'INVALID_PRICE' } as const) : pairFromPriceCents(cents, diffCents)
        })()
      : null

  if (result === null) return null
  if (!result.ok) {
    if (result.reason === 'NEGATIVE_PRICE') {
      throwBadRequest(`渠道价不能低于差价 ${diffCents / 100} 元，请调整渠道价`)
    }
    throwBadRequest('价格格式不正确，请检查渠道价')
  }
  return {
    price: result.value.priceCents / 100,
    channelPrice: result.value.channelPriceCents / 100,
  }
}

/**
 * 新写入的预付比例上限为 85%（R2）。
 * 存量 >85 产品不静默改写；显式编辑时要求先下调。
 */
function assertPrepayRatioWritable(raw: unknown): void {
  const parsed = parsePrepayRatio(raw)
  if (parsed.ok && parsed.value !== null && parsed.value > PREPAY_RATIO_CAP) {
    throwBadRequest(`预付比例不能超过 ${PREPAY_RATIO_CAP}%，存量超限产品请先下调`)
  }
}

/** 产品详情（允许写入 sales 供响应组装） */
export type ProductDetail = Product & { sales?: number }

/**
 * 选项归一化：只保留已知字段，compoundCode 仅严格 true 生效。
 * 单选框组内的选项名称允许重复（业务规则），因此这里不做去重/唯一性校验。
 */
function normalizeProductOptions(raw?: unknown[]): ProductOption[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.map((item) => {
    const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const label = String(record.label ?? '').trim()
    const limit = normalizeOptionLimitInput(record.limit)
    if (limit === null) {
      throwBadRequest('选项限制做单量必须为非负整数')
    }
    // 小程序码图只在小程序码资料上存在：没有时不留空字段，保持历史 options 结构不变
    const scanImageUrl = record.scanImageUrl === undefined || record.scanImageUrl === null
      ? ''
      : String(record.scanImageUrl).trim()
    return {
      label,
      limit,
      redirectUrl: record.redirectUrl === undefined || record.redirectUrl === null ? '' : String(record.redirectUrl).trim(),
      ...(scanImageUrl ? { scanImageUrl } : {}),
      compoundCode: record.compoundCode === true,
    }
  })
}

export interface ProductListParams {
  page?: number
  pageSize?: number
  category?: string
  /** 多个分类值（用户端归并后的分类组使用），与 category 互斥 */
  categories?: string[]
  status?: string
  managerId?: string
  keyword?: string
  adminMode?: boolean
  /** 用户端团队可见性比较键；后台（管理员/经理）不传即不受限 */
  teamKey?: string
}

export interface ProductCreateData {
  title: string
  description?: string
  price?: number
  /** 渠道价（元）：渠道经理与平台结算单价；传了就按「渠道价 − 差价」推导 price */
  channelPrice?: number
  /** 预付佣金比例 0-100；空值表示不预付 */
  prepayRatio?: number | null
  category?: string
  categoryId?: string
  categoryNameSnapshot?: string
  status?: string
  managerId?: string
  coverImage?: string
  images?: string[]
  stock?: number
  options?: unknown[]
  /** 发布人；经理侧强制为本人，管理员可指定 */
  publishedBy?: string
}

export interface ProductUpdateData {
  title?: string
  description?: string
  price?: number
  /** 渠道价（元）：传了就按「渠道价 − 差价」推导 price；与 price 同传时以渠道价为准 */
  channelPrice?: number
  originalPrice?: number
  /** 预付佣金比例 0-100；null 表示不预付 */
  prepayRatio?: number | null
  category?: string
  categoryId?: string
  categoryNameSnapshot?: string
  status?: string
  managerId?: string
  coverImage?: string
  images?: string[]
  stock?: number
  options?: unknown[]
  publishedAt?: string | Date | null
  publishedBy?: string
  offlineReason?: string
  offlineAt?: string | Date | null
}

/** product_categories 表行结构 */
interface CategoryRow {
  id: string
  name: string
  value: string
}

/** managers 表行中本服务消费的字段 */
interface ManagerStatusRow {
  id: string
  status: string
}

/** products 表行中仅取 id 的场景（标题重复检查） */
interface ProductIdRow {
  id: string
}

/** products 表原始行中 updateProduct 消费的字段 */
interface ProductExistingRow {
  managerId?: string
  status?: string
  title?: string
  ownerType?: string
  publishedAt?: string | Date | null
  price?: number | string | null
  priceCents?: number | string | null
  options?: string | null
}

export type ProductActorRole = 'admin' | 'manager' | 'user'

export interface ProductService {
  getProducts(params: ProductListParams): Promise<{ list: ProductWithSales[]; total: number }>

  getProductById(id: string): Promise<{ product: ProductDetail; sales: number }>

  createProduct(productData: ProductCreateData, actorRole?: ProductActorRole): Promise<Product>

  updateProduct(
    id: string,
    managerId: string,
    updateData: ProductUpdateData,
    actorRole?: ProductActorRole
  ): Promise<Product | null>

  deleteProduct(id: string, managerId: string): Promise<void>

  offlineAllPublished(managerId: string): Promise<ProductBatchOfflineResult>
}

@injectable()
export class ProductServiceImpl implements ProductService {
  constructor(
    @inject(DatabaseService) private db: DatabaseService,
    @inject(CacheService) private cache: CacheService
  ) {}

  private async getCategoryInfo(categoryValue?: string, categoryId?: string): Promise<CategoryRow | null> {
    if (categoryId) {
      const category = await queryOne<CategoryRow>('SELECT * FROM product_categories WHERE id = ?', [categoryId])
      if (category) return category
    }

    if (categoryValue) {
      const category = await queryOne<CategoryRow>('SELECT * FROM product_categories WHERE value = ? AND status = ?', [categoryValue, 'active'])
      if (category) return category
    }

    if (categoryValue) {
      const category = await queryOne<CategoryRow>('SELECT * FROM product_categories WHERE value = ?', [categoryValue])
      if (category) return category
    }

    if (categoryValue) {
      const category = await queryOne<CategoryRow>("SELECT * FROM product_categories WHERE name LIKE ? ESCAPE '!' AND status = ?", [likeContains(categoryValue), 'active'])
      if (category) return category
    }
    
    return null
  }

  async getProducts(params: ProductListParams) {
    const { page = 1, pageSize = 10, category, categories, status, managerId, keyword, adminMode, teamKey } = params

    const result = await getProductsPaginated({
      page,
      pageSize,
      category,
      categories,
      status,
      managerId,
      keyword,
      adminMode,
      teamKey,
    })

    return result
  }

  async getProductById(id: string) {
    const cacheKey = CacheKeys.PRODUCT_DETAIL(id)

    const cached = await this.cache.get<{ product: ProductDetail; sales: number }>(cacheKey)
    if (cached) {
      return cached
    }

    const products = await this.db.readProducts()
    const product = products.find((p) => p.id === id)

    if (!product) {
      throwNotFound('产品不存在', ErrorCode.PRODUCT_NOT_FOUND)
    }

    const orders = await this.db.readOrders()
    // 销量只统计成交口径订单（已通过/待发放/已结算），待审核与已驳回不计入
    const sales = orders.filter((o) => o.productId === product.id && isSaleOrderStatus(o.status)).length

    // 选项剩余额度：待审核/已通过/待发放/已结算占用，驳回与删除不占用（readOrders 已排除删除/合并）
    const optionUsage = new Map<string, number>()
    orders.forEach((o) => {
      if (o.productId !== product.id || !isOptionQuotaOccupyingStatus(o.status)) return
      const label = (o.optionLabel || '').trim()
      optionUsage.set(label, (optionUsage.get(label) || 0) + 1)
    })
    const options = (product.options || []).map((option) => {
      const limit = parseOptionLimit(option.limit)
      if (limit === undefined) return option
      const used = optionUsage.get((option.label || '').trim()) || 0
      return { ...option, remaining: Math.max(0, limit - used) }
    })
    const result = {
      product: options.length > 0 ? { ...product, options } : product,
      sales,
    }

    await this.cache.set(cacheKey, result, CacheTTL.MEDIUM)
    return result
  }

  async createProduct(productData: ProductCreateData, actorRole?: ProductActorRole) {
    const invalid = validateProductFields(productData as unknown as Record<string, unknown>)
    if (invalid) {
      throwBadRequest(invalid)
    }
    assertPrepayRatioWritable(productData.prepayRatio)

    // 双价口径：传渠道价就按「渠道价 − 差价」落库，只传 price 则按「放单价 + 差价」反推渠道价
    const pricePair = resolvePriceWrite(productData, env.channelPrice.diffCents)

    const title = (productData.title || '').trim()

    if (!title) {
      throwBadRequest('产品标题不能为空')
    }

    const managerId = (productData.managerId || '').trim()
    if (!managerId) {
      throwBadRequest('经理信息缺失，请重新登录')
    }
    
    const manager = await queryOne<ManagerStatusRow>('SELECT id, status FROM managers WHERE id = ?', [managerId])
    if (!manager) {
      throwBadRequest('经理账户不存在，请重新登录')
    }
    
    if (manager.status !== 'active') {
      throwBadRequest('经理账户状态异常，无法创建产品')
    }

    // 团队放单「只能 1 个产品」：服务层先校验拿可读文案，库层 publisherSlot 唯一索引兜底并发。
    // 返回值即本次建品的 ownerType，普通经理沿用 'manager'，与存量产品口径一致。
    const ownerType = await assertPublisherProductQuota(managerId)
    if (ownerType === 'publisher') {
      // 应缴前置（§7.3 R2'）：未结清应缴禁止新建
      await assertPublisherNoUnsettledDue(managerId)
    }

    const duplicate = await queryOne<ProductIdRow>('SELECT id FROM products WHERE title = ?', [title])
    if (duplicate) {
      throwConflict('产品标题已存在，请修改后重新发布')
    }

    const categoryInfo = await this.getCategoryInfo(productData.category, productData.categoryId)
    
    const now = new Date().toISOString()
    const isPublisherOwner = ownerType === 'publisher'
    // 团队放单产品必须平台审核：一律先落 draft，由审核工单通过后才 published（方案 §7.3 / Q3）
    const normalizedStatus = isPublisherOwner
      ? 'draft'
      : (productData.status || 'published').toLowerCase().trim()
    // 状态合法性 + 角色边界：经理不能把商品置为管理员下架态
    if (!isValidProductStatus(normalizedStatus)) {
      throwBadRequest('商品状态不合法')
    }
    if (actorRole === 'manager' && !(MANAGER_WRITABLE_STATUSES as readonly string[]).includes(normalizedStatus)) {
      throwForbidden('经理无权设置该商品状态')
    }
    const finalStatus = normalizedStatus

    // 库存：空值 = 不限量(-1)，0 = 售罄，正整数 = 剩余数量
    const stock = normalizeStockInput(productData.stock)
    if (stock === null) {
      throwBadRequest('库存必须为 -1 到 1000000 的整数（-1 表示不限量）')
    }

    const product = {
      id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ...productData,
      // 预付强制点 1（建品）：团队放单产品忽略入参、强制 0，不掷错以免打断后台代建
      ...(isPublisherOwner ? { prepayRatio: 0 } : {}),
      ...(pricePair ? { price: pricePair.price, channelPrice: pricePair.channelPrice } : {}),
      options: normalizeProductOptions(productData.options),
      managerId: managerId,
      ownerType,
      stock,
      // 分类三字段必须同时补齐：只按 categoryId 创建时（AI 工作台批量导入）
      // 若 category 留空，用户端靠快照仍能展示分类，但导出等按 value 取数的链路会丢分类
      category: productData.category || categoryInfo?.value || '',
      categoryId: categoryInfo?.id || productData.categoryId || '',
      categoryNameSnapshot: categoryInfo?.name || productData.categoryNameSnapshot || '',
      status: finalStatus,
      // 发布人只允许是当前经理本人，避免前端伪造
      publishedBy: actorRole === 'manager' ? managerId : productData.publishedBy,
      publishedAt: finalStatus === 'published' ? now : undefined,
      createdAt: now,
      updatedAt: now,
    }

    const persist = async (): Promise<Product | null> => {
      await insertProduct(product as Product)
      const saved = await readProduct(product.id)
      // 安全：禁止使用 cache.flush()，它会执行 Redis FLUSHDB，连带清空 refresh token、
      // access token 黑名单、管理员单点登录令牌所在键空间；此处只做产品域精准失效。
      await this.cache.delete(CacheKeys.PRODUCT_DETAIL(product.id))
      await this.cache.deletePattern('product:list:*')
      return saved
    }

    // 同做单链接冲突校验 + 按链接加锁：集中在此实现，经理端「新建即发布」也必须过这一关
    let savedProduct: Product | null
    let notice: string | null = null
    try {
      if (finalStatus === 'published') {
        const guarded = await productLinkConflictService.guardPublish(
          {
            productTitle: title,
            managerId,
            price: Number(product.price ?? 0),
            options: product.options,
          },
          persist
        )
        savedProduct = guarded.result
        notice = guarded.notice
      } else {
        savedProduct = await persist()
      }
    } catch (error) {
      // 并发建品撞上团队放单槽位唯一索引：映射成可读 409，而不是 500「创建失败」
      if (isPublisherSlotConflict(error)) {
        throwConflict(PUBLISHER_QUOTA_RACE_MESSAGE)
      }
      throw error
    }

    if (savedProduct && notice) {
      ;(savedProduct as Product & { linkConflictNotice?: string }).linkConflictNotice = notice
    }

    // 团队放单产品强制平台审核：落 draft 后立即生成审核工单（source=publisher）
    if (isPublisherOwner && savedProduct) {
      await productListingRequestService.submitForProduct({
        productId: savedProduct.id,
        productTitle: title,
        managerId,
        source: 'publisher',
      })
      ;(savedProduct as Product & { listingReviewSubmitted?: boolean }).listingReviewSubmitted = true
    }

    return savedProduct as Product
  }

  async updateProduct(
    id: string,
    managerId: string,
    updateData: ProductUpdateData,
    actorRole?: ProductActorRole
  ) {
    const invalid = validateProductFields(updateData as unknown as Record<string, unknown>)
    if (invalid) {
      throwBadRequest(invalid)
    }
    assertPrepayRatioWritable(updateData.prepayRatio)

    const existing = await queryOne<ProductExistingRow>('SELECT * FROM products WHERE id = ?', [id])
    if (!existing) {
      throwNotFound('产品不存在', ErrorCode.PRODUCT_NOT_FOUND)
    }

    if (updateData.managerId && existing.managerId !== updateData.managerId) {
      throwForbidden('无权操作此产品')
    }
    const isPublisherOwner = String(existing.ownerType || '') === 'publisher'

    // 状态与发布人边界：
    // - 经理只能在 draft/published/offline 之间切换，且不能改变管理员下架态；
    // - 被管理员下架的商品，经理提交「上架」时不再直接报错，而是生成待审核工单，
    //   商品保持 admin_offline，待管理员审核通过后再真正上架；
    // - 发布人由服务端决定，经理不能伪造。
    let listingReviewSubmitted = false
    if (actorRole === 'manager') {
      const nextStatus = updateData.status === undefined ? undefined : String(updateData.status).toLowerCase().trim()
      if (nextStatus !== undefined) {
        if (!(MANAGER_WRITABLE_STATUSES as readonly string[]).includes(nextStatus)) {
          throwForbidden('经理无权设置该商品状态')
        }
        if ((existing.status || '').toLowerCase() === 'admin_offline') {
          if (nextStatus === 'published') {
            listingReviewSubmitted = true
          } else {
            throwForbidden('该商品已被管理员下架，仅管理员可恢复')
          }
        }
      }
    } else if (updateData.status !== undefined && !isValidProductStatus(updateData.status)) {
      throwBadRequest('商品状态不合法')
    }

    const title = (updateData.title || '').trim()
    if (title) {
      const duplicate = await queryOne<ProductIdRow>('SELECT id FROM products WHERE title = ? AND id != ?', [title, id])
      if (duplicate) {
        throwConflict('产品标题已存在，请修改后重新发布')
      }
    }

    let updatedFields: ProductUpdateData = { ...updateData }
    // 预付强制点 2（改品）：团队放单产品忽略入参、强制 0；显式传非 0 直接 400 更直观
    if (isPublisherOwner && Object.prototype.hasOwnProperty.call(updateData, 'prepayRatio')) {
      const raw = updateData.prepayRatio
      const parsed = raw === null || raw === undefined ? null : Number(raw)
      if (parsed !== null && Number.isFinite(parsed) && parsed !== 0) {
        throwBadRequest('团队放单产品不支持预付，请勿设置预付比例')
      }
      updatedFields.prepayRatio = 0
    }
    // 团队放单产品上架必须平台审核：草稿/下架态提交「上架」只生成审核工单，状态保持 draft
    let publisherListingReview = false
    if (
      isPublisherOwner &&
      String(existing.status || '').toLowerCase().trim() !== 'admin_offline' &&
      String(updateData.status ?? '').toLowerCase().trim() === 'published'
    ) {
      publisherListingReview = true
      updatedFields.status = 'draft'
    }
    // 双价口径：本次传了渠道价（或只有 price）就成对重写；只改标题/库存/状态时保持原有渠道价，
    // 历史产品（渠道价为 NULL）继续按放单价结算，不因一次无关编辑被补价
    const pricePair = resolvePriceWrite(updateData, env.channelPrice.diffCents)
    if (pricePair) {
      updatedFields.price = pricePair.price
      updatedFields.channelPrice = pricePair.channelPrice
    }
    if (Object.prototype.hasOwnProperty.call(updateData, 'options')) {
      updatedFields.options = normalizeProductOptions(updateData.options)
    }
    if (actorRole === 'manager') {
      delete updatedFields.publishedBy
    }
    if (updatedFields.status !== undefined) {
      updatedFields.status = String(updatedFields.status).toLowerCase().trim()
    }
    if (updatedFields.stock !== undefined) {
      const stock = normalizeStockInput(updatedFields.stock)
      if (stock === null) {
        throwBadRequest('库存必须为 -1 到 1000000 的整数（-1 表示不限量）')
      }
      updatedFields.stock = stock
    }
    if (updatedFields.category || updatedFields.categoryId) {
      const categoryInfo = await this.getCategoryInfo(updateData.category, updateData.categoryId)
      if (categoryInfo) {
        updatedFields.categoryId = categoryInfo.id
        updatedFields.categoryNameSnapshot = categoryInfo.name
        if (!updateData.category) {
          updatedFields.category = categoryInfo.value
        }
      }
    }

    const now = new Date()
    const nowStr = formatBeijingDateTime(now)
    // 提交审核时仍保持管理员下架态，避免绕过管理员直接上架
    if (listingReviewSubmitted) {
      updatedFields.status = 'admin_offline'
    }
    updatedFields.publishedAt = updatedFields.status === 'published' && !existing.publishedAt ? nowStr : existing.publishedAt

    // 同做单链接冲突校验：
    // - 本次是「上架动作」（草稿/已下架/管理员下架 → 已上架），或
    // - 已上架产品的推广费/做单链接发生变化（改价、换文件）
    // 都按写入后的价格与选项比对；仅改标题/描述/库存的已上架产品不再重复校验，
    // 避免历史脏数据导致经理连正常编辑都被拦住。
    const resultingStatus = String(updatedFields.status ?? existing.status ?? '').toLowerCase().trim()
    const existingPrice = readYuan(existing.priceCents, existing.price)
    const existingOptions = deserialize<ProductOption>(existing.options)
    const resultingPrice = updatedFields.price !== undefined ? Number(updatedFields.price) : existingPrice
    const resultingOptions: ProductOption[] | undefined = Object.prototype.hasOwnProperty.call(updateData, 'options')
      ? (updatedFields.options as ProductOption[] | undefined)
      : existingOptions
    const wasPublished = String(existing.status || '').toLowerCase().trim() === 'published'
    const publishTouched =
      !wasPublished ||
      Math.abs(resultingPrice - existingPrice) > 1e-6 ||
      !optionsEqual(existingOptions, resultingOptions)

    const persist = async (): Promise<Product | null> => {
      await updateProduct(id, updatedFields)
      return readProduct(id)
    }

    let updated: Product | null
    let linkConflictNotice: string | null = null
    if (resultingStatus === 'published' && publishTouched) {
      const guarded = await productLinkConflictService.guardPublish(
        {
          productId: id,
          productTitle: (updatedFields.title || existing.title || '').trim(),
          managerId: existing.managerId || managerId,
          price: resultingPrice,
          options: resultingOptions,
        },
        persist
      )
      updated = guarded.result
      linkConflictNotice = guarded.notice
    } else {
      updated = await persist()
    }

    if (updated && linkConflictNotice) {
      ;(updated as Product & { linkConflictNotice?: string }).linkConflictNotice = linkConflictNotice
    }

    if (listingReviewSubmitted) {
      await productListingRequestService.submitForProduct({
        productId: id,
        productTitle: (updatedFields.title || existing.title || '').trim(),
        managerId: existing.managerId || managerId,
        source: isPublisherOwner ? 'publisher' : undefined,
      })
      if (updated) {
        ;(updated as Product & { listingReviewSubmitted?: boolean }).listingReviewSubmitted = true
      }
    }

    if (publisherListingReview && updated) {
      await productListingRequestService.submitForProduct({
        productId: id,
        productTitle: (updatedFields.title || existing.title || '').trim(),
        managerId: existing.managerId || managerId,
        source: 'publisher',
      })
      ;(updated as Product & { listingReviewSubmitted?: boolean }).listingReviewSubmitted = true
    }

    await this.cache.delete(CacheKeys.PRODUCT_DETAIL(id))
    await this.cache.deletePattern('product:list:*')

    return updated
  }

  async deleteProduct(id: string, managerId: string) {
    const products = await this.db.readProducts()
    const product = products.find((p) => p.id === id)

    if (!product) {
      throwNotFound('产品不存在', ErrorCode.PRODUCT_NOT_FOUND)
    }

    if (managerId && product.managerId !== managerId) {
      throwForbidden('无权操作此产品')
    }

    // C3：佣金快照持有 productId 外键，有快照的产品必须改为下架，不能物理删除
    const snapshotRef = await queryOne<{ count: number | string }>(
      'SELECT COUNT(1) AS count FROM commission_snapshots WHERE productId = ?',
      [id]
    )
    if (Number(snapshotRef?.count ?? 0) > 0) {
      throwBadRequest('该产品存在佣金快照记录，不能删除；请改为下架')
    }

    await deleteProduct(id)

    await this.cache.delete(CacheKeys.PRODUCT_DETAIL(id))
    await this.cache.deletePattern('product:list:*')
  }

  /**
   * 一键下架：把指定经理名下全部已发布产品改为 offline。
   *
   * - managerId 必须由调用方从登录态（token）取得，不接受客户端传入，
   *   查询条件同时限定 managerId，从根本上避免操作到他人产品；
   * - 逐条复用 updateProduct，状态流转、经理权限边界、缓存失效与单条下架完全一致；
   * - 单条失败只记入失败清单，不影响其它产品。
   */
  async offlineAllPublished(managerId: string): Promise<ProductBatchOfflineResult> {
    // 产品由经理逐条创建，单人名下数量有天然上限，一次取回 id/title 后逐条下架即可；
    // 「一键下架」语义要求覆盖全部已发布产品，因此这里不做分页截断。
    const rows = (await query(
      'SELECT id, title FROM products WHERE managerId = ? AND status = ? ORDER BY createdAt DESC',
      [managerId, 'published']
    )) as Array<{ id: string; title: string }>

    const failures: ProductBatchOfflineFailure[] = []
    let successCount = 0

    for (const row of rows) {
      try {
        await this.updateProduct(row.id, managerId, { status: 'offline' }, 'manager')
        successCount += 1
      } catch (error) {
        failures.push({
          productId: row.id,
          productTitle: row.title,
          reason: getErrorMessage(error, '下架失败'),
        })
      }
    }

    return {
      total: rows.length,
      successCount,
      failureCount: failures.length,
      failures,
    }
  }
}

const cache = getGlobalCacheService()
const db: DatabaseService = {
  readProducts,
  readOrders,
  readUsers: async () => [],
  readCommissions: async () => [],
  readManagers: async () => [],
}

export const productService: ProductService = new ProductServiceImpl(db, cache)

export async function initializeCache(): Promise<void> {
  await cache.connect()
}

export async function closeCache(): Promise<void> {
  await cache.disconnect()
}
