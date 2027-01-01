import {
  ErrorCode,
  getErrorMessage,
  throwBadRequest,
  throwConflict,
  throwNotFound,
  type ProductOption,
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
import { deserialize } from '../data/utils.js'
import { CacheKeys, getCacheService } from './cache/index.js'
import { productLinkConflictService } from './ProductLinkConflictService.js'
import {
  normalizeProductTeamScopeInput,
  productTeamScopeService,
  type ProductTeamScopeInput,
} from './ProductTeamScopeService.js'
import { readYuan } from '../utils/moneyDualWrite.js'
import { assertPublisherNoUnsettledDue } from './PublisherQuota.js'
import { MAX_PAGE_SIZE } from '../utils/pagination.js'
import logger from '../utils/logger.js'

const STATUSES: ProductListingRequestStatus[] = ['pending', 'approved', 'rejected']
const REVIEW_ACTIONS = ['approve', 'reject'] as const
/** 一键通过单次处理的工单上限：防止历史积压过大时一次请求长时间占用 */
const BATCH_APPROVE_LIMIT = 200

export type ProductListingReviewAction = (typeof REVIEW_ACTIONS)[number]

interface ProductRowForReview {
  id: string
  title: string
  status: string
  ownerType?: string | null
  publishedAt?: string | Date | null
  /** 审核上架时用于同链接冲突比价 */
  price?: number | string | null
  priceCents?: number | string | null
  options?: string | null
}

export interface ProductListingReviewResult {
  request: ProductListingRequestRow
  productId: string
  productTitle: string
  action: ProductListingReviewAction
  /** 本次审核写入的订单资源分配；未提交分配时为空（保持产品原有分配） */
  teamScope?: { mode: ProductTeamScopeMode; teamNames: string[] }
  /** 同链接冲突提示（已自动下架低价产品），无需提示时为空 */
  linkConflictNotice?: string
}

/** 一键通过时的单条失败明细：失败不影响其它工单 */
export interface ProductListingBatchApproveFailure {
  requestId: string
  productId: string
  productTitle: string
  reason: string
}

export interface ProductListingBatchApproveResult {
  /** 本次实际尝试处理的条数 */
  total: number
  successCount: number
  failureCount: number
  failures: ProductListingBatchApproveFailure[]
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
      'SELECT id, title, status, ownerType, publishedAt, price, priceCents, options FROM products WHERE id = ?',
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

      // 团队放单上架前再校验应缴（§7.3 R2'）：未结清应缴不允许上架
      if (product.ownerType === 'publisher') {
        await assertPublisherNoUnsettledDue(request.managerId)
      }

      // 同做单链接冲突校验 + 按链接加锁：审核通过即上架，与管理端/经理端/AI 工作台共用同一套逻辑。
      // 价格不高于已上架的同链接产品时直接 409 阻止审核通过。
      let linkConflictNotice: string | null = null
      if (product.status !== 'published') {
        const guarded = await productLinkConflictService.guardPublish(
          {
            productId: product.id,
            productTitle: product.title,
            managerId: request.managerId,
            price: readYuan(product.priceCents, product.price),
            options: deserialize<ProductOption>(product.options),
          },
          async () => {
            await updateProduct(product.id, {
              status: 'published',
              offlineReason: '',
              offlineAt: null,
              publishedAt: product.publishedAt || new Date(),
            })
            await invalidateProductCache(product.id)
            return true
          }
        )
        linkConflictNotice = guarded.notice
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
        ...(linkConflictNotice ? { linkConflictNotice } : {}),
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

  /**
   * 一键通过当前所有待审核工单：
   * - 逐条复用 review（商品置为 published、缓存失效、同链接校验、工单闭环等副作用与单条通过一致），
   *   不提交订单资源分配，保持产品原有分配；
   * - 单条失败只记入失败清单，不影响其它工单；
   * - 空列表直接返回全 0 结果。
   */
  async approveAllPending(adminName: string): Promise<ProductListingBatchApproveResult> {
    const handled = new Set<string>()
    const failures: ProductListingBatchApproveFailure[] = []
    let successCount = 0

    // 通过的工单不再属于 pending，因此每轮都取第一页即可推进；
    // handled 用于跳过刚失败的工单，避免它们被反复重试成死循环。
    while (handled.size < BATCH_APPROVE_LIMIT) {
      const { list } = await this.list({ status: 'pending', page: 1, pageSize: MAX_PAGE_SIZE })
      const pending = list.filter((item) => !handled.has(item.id))
      if (pending.length === 0) break

      for (const item of pending) {
        if (handled.size >= BATCH_APPROVE_LIMIT) break
        handled.add(item.id)
        try {
          await this.review(item.id, 'approve', '', adminName)
          successCount += 1
        } catch (error) {
          failures.push({
            requestId: item.id,
            productId: item.productId,
            productTitle: item.productTitle,
            reason: getErrorMessage(error, '审核失败'),
          })
        }
      }
    }

    return {
      total: handled.size,
      successCount,
      failureCount: failures.length,
      failures,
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
