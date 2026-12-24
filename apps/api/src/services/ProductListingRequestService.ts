import {
  ErrorCode,
  getErrorMessage,
  throwBadRequest,
  throwConflict,
  throwNotFound,
  type ProductTeamScopeMode,
} from '@promo/shared'
import {
  countPendingListingRequests,
  countProductListingRequests,
  findProductListingRequestById,
  listProductListingRequests,
  queryOne,
  reviewProductListingRequest,
  updateProduct,
  upsertPendingListingRequest,
  type ProductListingRequestRow,
  type ProductListingRequestSource,
  type ProductListingRequestStatus,
} from '../data/index.js'
import { CacheKeys, getCacheService } from './cache/index.js'
import {
  normalizeProductTeamScopeInput,
  productTeamScopeService,
  type ProductTeamScopeInput,
} from './ProductTeamScopeService.js'
import logger from '../utils/logger.js'

const STATUSES: ProductListingRequestStatus[] = ['pending', 'approved', 'rejected']
const REVIEW_ACTIONS = ['approve', 'reject'] as const

export type ProductListingReviewAction = (typeof REVIEW_ACTIONS)[number]

interface ProductRowForReview {
  id: string
  title: string
  status: string
  publishedAt?: string | Date | null
}

export interface ProductListingReviewResult {
  request: ProductListingRequestRow
  productId: string
  productTitle: string
  action: ProductListingReviewAction
  /** 本次审核写入的订单资源分配；未提交分配时为空（保持产品原有分配） */
  teamScope?: { mode: ProductTeamScopeMode; teamNames: string[] }
}

function readText(value: unknown, label: string, maxLength: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throwBadRequest(`${label}格式不正确`)
  const text = value.trim()
  if (text.length > maxLength) throwBadRequest(`${label}不能超过 ${maxLength} 个字符`)
  return text
}

async function invalidateProductCache(productId: string): Promise<void> {
  try {
    const cache = getCacheService()
    await cache.delete(CacheKeys.PRODUCT_DETAIL(productId))
    await cache.deletePattern('product:list:*')
  } catch (error) {
    // 缓存失效失败不影响审核结果，列表最迟在 TTL 后自然恢复
    logger.warn('[商品上架审核] 缓存清理失败', {
      productId,
      error: getErrorMessage(error),
    })
  }
}

/**
 * 商品上架审核工单：
 * - 经理提交被管理员下架的商品时生成/刷新 pending 工单（source=manager）；
 * - AI 工作台生成 draft 产品时同一套工单链路自动提交（source=ai_workbench）；
 * - 管理员通过后商品状态改为 published，工单闭环；
 * - 驳回时商品保持不可上架态（admin_offline），并把审核意见写入下架理由，
 *   经理端沿用「下架理由 + 申请上架」链路看到原因并重新提交。
 */
export class ProductListingRequestService {
  async submitForProduct(input: {
    productId: string
    productTitle: string
    managerId: string
    requestNote?: string
    source?: ProductListingRequestSource
  }): Promise<ProductListingRequestRow> {
    let managerName = ''
    try {
      const manager = await queryOne<{ name?: string }>(
        'SELECT name FROM managers WHERE id = ?',
        [input.managerId]
      )
      managerName = manager?.name || ''
    } catch (error) {
      // 名称仅用于后台展示，查询失败不阻断提交
      logger.warn('[商品上架审核] 读取经理名称失败', {
        managerId: input.managerId,
        error: getErrorMessage(error),
      })
    }

    return upsertPendingListingRequest({
      productId: input.productId,
      productTitle: input.productTitle,
      managerId: input.managerId,
      managerName,
      requestNote: input.requestNote,
      source: input.source,
    })
  }

  async list(params: {
    status?: string
    keyword?: string
    page?: number
    pageSize?: number
  }): Promise<{ list: ProductListingRequestRow[]; total: number }> {
    const status = this.readListStatus(params.status)
    const keyword = readText(params.keyword, '关键词', 100)
    const query = {
      status,
      keyword: keyword || undefined,
      page: params.page,
      pageSize: params.pageSize,
    }
    const [list, total] = await Promise.all([
      listProductListingRequests(query),
      countProductListingRequests(query),
    ])
    return { list, total }
  }

  async countPending(): Promise<number> {
    return countPendingListingRequests()
  }

  async review(
    id: string,
    action: unknown,
    remark: unknown,
    adminName: string,
    teamScopeInput?: ProductTeamScopeInput
  ): Promise<ProductListingReviewResult> {
    if (typeof action !== 'string' || !REVIEW_ACTIONS.includes(action as ProductListingReviewAction)) {
      throwBadRequest('审核动作只能是通过或驳回')
    }
    const reviewAction = action as ProductListingReviewAction
    const adminRemark = readText(remark, '审核意见', 500)

    // 分配结果先校验后落库：非法选择直接 400，避免产品已上架、分配却没写成功的半成品状态
    const normalizedScope =
      reviewAction === 'approve' && teamScopeInput
        ? normalizeProductTeamScopeInput(teamScopeInput)
        : undefined
    if (normalizedScope) {
      await productTeamScopeService.ensureReady()
    }

    const request = await findProductListingRequestById(id)
    if (!request) {
      throwNotFound('上架审核工单不存在', ErrorCode.NOT_FOUND)
    }
    if (request.status !== 'pending') {
      throwConflict('该工单已处理，请刷新后重试')
    }

    const product = await queryOne<ProductRowForReview>(
      'SELECT id, title, status, publishedAt FROM products WHERE id = ?',
      [request.productId]
    )
    if (!product) {
      throwNotFound('商品不存在', ErrorCode.PRODUCT_NOT_FOUND)
    }

    if (reviewAction === 'approve') {
      if (
        product.status !== 'admin_offline' &&
        product.status !== 'published' &&
        product.status !== 'draft'
      ) {
        throwConflict('商品当前状态不支持审核上架，请刷新后重试')
      }

      if (product.status !== 'published') {
        await updateProduct(product.id, {
          status: 'published',
          offlineReason: '',
          offlineAt: null,
          publishedAt: product.publishedAt || new Date(),
        })
        await invalidateProductCache(product.id)
      }

      const approved = await reviewProductListingRequest(id, 'approved', adminRemark, adminName)
      if (!approved) throwNotFound('上架审核工单不存在', ErrorCode.NOT_FOUND)

      // 订单资源分配：审核通过时随上架一起写入；未提交则保持产品原有分配（存量=全部团队）
      let appliedScope: ProductListingReviewResult['teamScope']
      if (normalizedScope) {
        const saved = await productTeamScopeService.setScope(product.id, {
          mode: normalizedScope.mode,
          teamNames: normalizedScope.teams.map((team) => team.teamName),
        })
        appliedScope = {
          mode: saved.mode,
          teamNames: saved.teams.map((team) => team.teamName),
        }
      }

      return {
        request: approved,
        productId: product.id,
        productTitle: product.title,
        action: reviewAction,
        ...(appliedScope ? { teamScope: appliedScope } : {}),
      }
    }

    // 驳回：工单闭环，商品保持不可上架态；审核意见回写为最新下架理由。
    // AI 工作台生成的 draft 没有可回退的下架态，统一落到 admin_offline，
    // 这样经理端「查看理由 / 申请上架」链路无需新增分支即可看到驳回原因并重新提交。
    if (product.status === 'draft') {
      await updateProduct(product.id, {
        status: 'admin_offline',
        offlineReason: adminRemark,
      })
      await invalidateProductCache(product.id)
    } else if (adminRemark && product.status === 'admin_offline') {
      await updateProduct(product.id, { offlineReason: adminRemark })
      await invalidateProductCache(product.id)
    }
    const rejected = await reviewProductListingRequest(id, 'rejected', adminRemark, adminName)
    if (!rejected) throwNotFound('上架审核工单不存在', ErrorCode.NOT_FOUND)
    return {
      request: rejected,
      productId: product.id,
      productTitle: product.title,
      action: reviewAction,
    }
  }

  private readListStatus(value: unknown): ProductListingRequestStatus | 'all' {
    if (value === undefined || value === null || value === '' || value === 'all') return 'all'
    if (typeof value !== 'string' || !STATUSES.includes(value as ProductListingRequestStatus)) {
      throwBadRequest('工单状态筛选取值不正确')
    }
    return value as ProductListingRequestStatus
  }
}

export const productListingRequestService = new ProductListingRequestService()
