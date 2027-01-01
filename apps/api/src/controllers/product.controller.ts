import { Request, Response } from 'express'
import { getErrorMessage } from '@promo/shared'
import type { DispatchChangeTag, Product, PublicProduct } from '@promo/shared/types'
import { sendSuccess, sendError, sendPagination, sendServerError } from '../utils/response.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import { sanitizeRichText } from '../utils/sanitize.js'
import { normalizeProductFields, validateProductFields } from '../utils/productFields.js'
import { productService } from '../services/index.js'
import { assertPublisherProductQuota, warnPublisherProductChurn } from '../services/PublisherQuota.js'
import { productTeamScopeService, shouldApplyTeamScope } from '../services/ProductTeamScopeService.js'
import { teamNameKeyOf } from '../services/TeamNameService.js'
import { readDispatchTagByProductId } from '../data/dispatchSnapshot.js'
import { readProduct } from '../data/index.js'
import logger from '../utils/logger.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { ResourcePermissionChecker } from '../middleware/resourcePermission.js'
import { env } from '../config/env.js'

/**
 * 访客脱敏：公开产品读接口在无有效身份时不下发真实价格。
 * 返回新对象，避免修改服务层缓存中的产品对象（缓存对象会被多个请求复用）。
 */
export const maskProductPriceForGuest = (product: Product): PublicProduct => ({
  ...product,
  price: null,
  originalPrice: null,
  // 渠道价属于平台与渠道经理的结算价，访客一律不下发
  channelPrice: null,
  priceMasked: true,
})

/**
 * 渠道价脱敏：只有管理员/经理能看到渠道价，用户端（含已登录普通用户）一律置空。
 * 返回新对象，避免修改服务层缓存中的产品对象（缓存对象会被多个角色复用）。
 */
export const hideChannelPriceForUser = <T extends Product>(product: T): T =>
  product.channelPrice === undefined || product.channelPrice === null
    ? product
    : ({ ...product, channelPrice: null } as T)

/**
 * 用户端产品大厅：附加「一键派单」产出的变更水印标签。
 * 标签来自最近两次派单快照的对比（与派单表「更新状态」列同口径），
 * 读取失败按无标签降级，不影响产品列表本身返回。
 */
const attachDispatchTags = async <T extends { id: string }>(
  list: T[]
): Promise<(T & { dispatchTag?: DispatchChangeTag })[]> => {
  if (list.length === 0) return list
  try {
    const tagByProductId = await readDispatchTagByProductId()
    if (tagByProductId.size === 0) return list
    return list.map((product) => {
      const dispatchTag = tagByProductId.get(product.id)
      return dispatchTag ? { ...product, dispatchTag } : product
    })
  } catch (error) {
    logger.warn('[ProductController] 读取派单变更水印失败，本次不展示水印', {
      error: getErrorMessage(error),
    })
    return list
  }
}

/**
 * 获取产品列表
 * 支持分页、分类筛选、状态筛选、经理筛选和关键词搜索
 * @param req - HTTP请求对象，包含查询参数（page, pageSize, category, status, managerId, keyword）
 * @param res - HTTP响应对象
 */
export const getProducts = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    const { page = '1', pageSize = '10', category, categories, status, keyword, adminMode } = req.query
    const pageNum = parsePage(page)
    const pageSizeNum = parsePageSize(pageSize)

    // 用户端归并分类组：多个二级分类值以逗号分隔；显式传空表示该组暂无分类
    const categoryValues = typeof categories === 'string'
      ? categories.split(',').map(v => v.trim()).filter(Boolean)
      : undefined

    // 根据用户角色自动设置managerId
    let managerId = req.query.managerId as string
    if (user && user.role === 'manager') {
      // 经理只能查看自己的产品
      managerId = user.id
    }

    logger.info('[ProductController] 获取产品列表', {
      userId: user?.id,
      role: user?.role,
      managerId,
      category,
      status,
      keyword
    })

    // M10：仅管理员/经理可查看非上架产品；访客与普通用户强制只看已上架
    const canViewUnpublished = user?.role === 'admin' || user?.role === 'manager'
    const effectiveStatus = canViewUnpublished ? (status as string) : 'published'

    // 订单资源分配：用户端（普通用户/访客）按所属团队过滤，后台可见全部。
    // 过滤下推到 SQL 的 WHERE，保证分页 total 与列表口径一致。
    const teamKey = shouldApplyTeamScope(user?.role)
      ? teamNameKeyOf(await productTeamScopeService.resolveActorTeamName(user))
      : undefined

    const { list, total } = await productService.getProducts({
      page: pageNum,
      pageSize: pageSizeNum,
      category: category as string,
      categories: categoryValues,
      status: effectiveStatus,
      managerId,
      keyword: keyword as string,
      // 仅管理员可开启管理视图，避免普通用户/经理通过 query 参数绕过可见性限制
      adminMode: user?.role === 'admin' && String(adminMode).toLowerCase() === 'true',
      teamKey,
    })

    // 访客（无有效身份）不下发真实价格；已登录用户/经理/管理员保持原值。
    // 渠道价只对管理员/经理下发，普通用户即使登录也脱敏。
    const visibleList: PublicProduct[] = user
      ? list.map((product) => (canViewUnpublished ? product : hideChannelPriceForUser(product)))
      : list.map(maskProductPriceForGuest)

    // 仅用户端大厅（访客/普通用户）附加派单变更水印；
    // 管理员/经理产品管理视图不附带，避免把对比标记混进后台数据
    const resultList = canViewUnpublished ? visibleList : await attachDispatchTags(visibleList)

    sendPagination(res, resultList, total, pageNum, pageSizeNum)
  } catch (error) {
    logger.error('[ProductController] 获取产品列表失败', {
      error: getErrorMessage(error),
      stack: error instanceof Error ? error.stack : undefined
    })
    sendServerError(res, error, '获取失败')
  }
}

/**
 * 渠道价口径元数据：前端表单用「渠道价 − 差价」实时预览用户端推广费。
 * 差价只从服务端下发，避免前端硬编码 2 元后与后端配置漂移。
 */
export const getPriceMeta = async (_req: Request, res: Response): Promise<void> => {
  sendSuccess(res, { channelPriceDiff: env.channelPrice.diffCents / 100 })
}

/**
 * 获取单个产品详情
 * 根据产品ID查询产品信息，并统计该产品的做单量
 * @param req - HTTP请求对象，包含产品ID（req.params.id）
 * @param res - HTTP响应对象
 * @returns 产品详细信息，包含销售数量
 */
export const getProductById = async (req: Request, res: Response): Promise<void> => {
  const id = req.params.id as string
  try {
    const user = req.user
    
    logger.info('[ProductController] 获取产品详情', {
      productId: id,
      userId: user?.id,
      role: user?.role
    })

    // 使用资源权限检查器进行二次验证（可选，因为中间件已经检查过）
    if (user && user.role !== 'admin') {
      const check = await ResourcePermissionChecker.checkProduct(user.id, user.role, id, 'read')
      if (!check.allowed) {
        return sendError(res, check.message || '无权访问', 403)
      }
    }

    const { product, sales } = await productService.getProductById(id)

    // 订单资源分配：不在可见范围内的团队，详情同样不可访问（不能只在列表过滤）
    if (shouldApplyTeamScope(user?.role)) {
      const teamName = await productTeamScopeService.resolveActorTeamName(user)
      if (!(await productTeamScopeService.isVisibleToTeam(id, teamName))) {
        logger.info('[ProductController] 产品未对当前团队开放，拒绝详情访问', {
          productId: id,
          userId: user?.id,
          teamName,
        })
        return sendError(res, '该产品暂未对您的团队开放', 403)
      }
    }

    // M10：访客/普通用户不允许读取草稿或下架产品，返回明确文案供前端友好提示
    const canViewUnpublished = user?.role === 'admin' || user?.role === 'manager'
    if (!canViewUnpublished && product.status !== 'published') {
      return sendError(res, '该产品已下架', 403)
    }

    product.sales = sales
    // 访客（无有效身份）不下发真实价格；已登录用户只脱敏渠道价；经理/管理员保持原值
    if (!user) {
      return sendSuccess(res, maskProductPriceForGuest(product))
    }
    sendSuccess(res, canViewUnpublished ? product : hideChannelPriceForUser(product))
  } catch (error) {
    logger.error('[ProductController] 获取产品详情失败', {
      productId: id,
      error: getErrorMessage(error)
    })
    sendServerError(res, error, '获取失败')
  }
}

/**
 * 创建产品
 * 验证产品标题唯一性，生成产品ID，并保存到数据库
 * @param req - HTTP请求对象，包含产品数据（title, description, price等）
 * @param res - HTTP响应对象
 * @returns 新创建的产品信息
 */
/**
 * M5：价格/库存入参校验（实现见 utils/productFields.ts）。
 * 以真实落库字段 price 为准，0 ≤ 价格 ≤ 10000 且最多两位小数；
 * 库存为 -1（不限量）到 1000000 的整数，0 表示售罄。
 * @returns 错误文案；合法返回 null
 */
export const createProduct = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    const body = normalizeProductFields(req.body as Record<string, unknown>)
    const invalid = validateProductFields(body)
    if (invalid) {
      return sendError(res, invalid, 400)
    }
    // 富文本描述入库前净化，防存储型 XSS（用户端 v-html 渲染）
    if (typeof body.description === 'string') {
      body.description = sanitizeRichText(body.description)
    }
    const productData = {
      ...body,
      // 确保managerId是当前用户的ID（经理自己创建自己的产品）
      managerId: user?.role === 'manager' ? user.id : body.managerId
    }

    logger.info('[ProductController] 创建产品', {
      userId: user?.id,
      role: user?.role,
      managerId: productData.managerId
    })

    // 接口层预检（三层防线之一）：团队放单已有 1 个产品时直接 409，不进入建品事务
    await assertPublisherProductQuota(String(productData.managerId || ''))

    const savedProduct = await productService.createProduct(productData as never, user?.role)
    logger.info('[ProductController] 产品创建成功', { productId: savedProduct.id })
    // 团队放单建品留痕 + 换品计数告警（§7.2 R4：只记数与告警，不改业务结果）
    if (savedProduct.ownerType === 'publisher') {
      await logAdminOperation(req, {
        operationType: 'create',
        targetType: 'product',
        targetId: savedProduct.id,
        targetName: savedProduct.title || savedProduct.id,
        reason: '团队放单新建产品（需平台审核后上架）',
      })
      await warnPublisherProductChurn(savedProduct.managerId || '')
    }
    // 同链接冲突提示（已自动下架低价二手单）随成功文案一起返回
    const notice = (savedProduct as Product & { linkConflictNotice?: string }).linkConflictNotice
    sendSuccess(res, savedProduct, notice ? `创建成功；${notice}` : '创建成功')
  } catch (error) {
    logger.error('[ProductController] 创建产品失败', {
      error: getErrorMessage(error)
    })
    sendServerError(res, error, '创建失败')
  }
}

/**
 * 更新产品信息
 * 验证产品存在性和归属权限，检查标题唯一性，更新产品数据
 * @param req - HTTP请求对象，包含产品ID（req.params.id）和更新数据
 * @param res - HTTP响应对象
 * @returns 更新后的产品信息
 */
export const updateProductById = async (req: Request, res: Response): Promise<void> => {
  const id = req.params.id as string
  try {
    const user = req.user
    const body = normalizeProductFields(req.body as Record<string, unknown>)
    const invalid = validateProductFields(body)
    if (invalid) {
      return sendError(res, invalid, 400)
    }
    // 从用户信息中获取managerId（中间件已经验证了权限）
    const managerId = user?.role === 'manager' ? user.id : (body.managerId as string || '')

    // 富文本描述入库前净化，防存储型 XSS（用户端 v-html 渲染）
    if (typeof body.description === 'string') {
      body.description = sanitizeRichText(body.description)
    }

    logger.info('[ProductController] 更新产品', {
      productId: id,
      userId: user?.id,
      role: user?.role
    })

    const updated = await productService.updateProduct(id, managerId, body, user?.role)
    const listingReviewSubmitted = Boolean(
      (updated as (Product & { listingReviewSubmitted?: boolean }) | null)?.listingReviewSubmitted
    )
    // 同链接冲突提示（已自动下架低价二手单）随成功文案一起返回
    const linkConflictNotice = (updated as (Product & { linkConflictNotice?: string }) | null)?.linkConflictNotice
    logger.info('[ProductController] 产品更新成功', { productId: id, listingReviewSubmitted })
    const baseMessage = listingReviewSubmitted ? '已提交上架审核，请等待管理员审核' : '更新成功'
    sendSuccess(res, updated, linkConflictNotice ? `${baseMessage}；${linkConflictNotice}` : baseMessage)
  } catch (error) {
    logger.error('[ProductController] 更新产品失败', {
      productId: id,
      error: getErrorMessage(error)
    })
    sendServerError(res, error, '更新失败')
  }
}

/**
 * 一键下架：把当前登录经理名下全部已发布产品置为下架。
 * 经理身份只认 token，忽略客户端传入的 managerId/productIds，
 * 服务层查询同时按 managerId 限定，确保只能操作本人（团队）产品。
 * @param req - HTTP请求对象（无需业务参数）
 * @param res - HTTP响应对象，返回成功/失败数量与失败明细
 */
export const offlineAllProducts = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = req.user
    if (!user || user.role !== 'manager') {
      return sendError(res, '仅渠道经理可执行一键下架', 403)
    }

    logger.info('[ProductController] 一键下架全部已发布产品', { managerId: user.id })
    const result = await productService.offlineAllPublished(user.id)
    logger.info('[ProductController] 一键下架完成', {
      managerId: user.id,
      total: result.total,
      successCount: result.successCount,
      failureCount: result.failureCount,
    })

    const message =
      result.total === 0
        ? '当前没有已发布的产品'
        : result.failureCount > 0
          ? `已下架 ${result.successCount} 个，${result.failureCount} 个失败`
          : `已下架 ${result.successCount} 个产品`
    sendSuccess(res, result, message)
  } catch (error) {
    logger.error('[ProductController] 一键下架失败', {
      managerId: req.user?.id,
      error: getErrorMessage(error),
    })
    sendServerError(res, error, '一键下架失败')
  }
}

/**
 * 删除产品
 * 验证产品存在性和归属权限，只有产品所有者才能删除
 * @param req - HTTP请求对象，包含产品ID（req.params.id）和经理ID（req.query.managerId）
 * @param res - HTTP响应对象
 * @returns 删除操作结果
 */
export const deleteProductById = async (req: Request, res: Response): Promise<void> => {
  const id = req.params.id as string
  try {
    const user = req.user
    
    // 从用户信息中获取managerId
    const managerId = user?.role === 'manager' ? user.id : (req.query.managerId as string || '')

    logger.info('[ProductController] 删除产品', {
      productId: id,
      userId: user?.id,
      role: user?.role,
      managerId
    })

    // 团队放单删品前取标题用于审计留痕（删后无行可查）
    const publisherProduct =
      user?.accountType === 'publisher' ? await readProduct(id).catch(() => null) : null

    await productService.deleteProduct(id, managerId)
    logger.info('[ProductController] 产品删除成功', { productId: id })

    if (user?.accountType === 'publisher') {
      await logAdminOperation(req, {
        operationType: 'delete',
        targetType: 'product',
        targetId: id,
        targetName: publisherProduct?.title || id,
        reason: '团队放单删除产品（换品留痕）',
      })
      await warnPublisherProductChurn(managerId || user.id)
    }

    sendSuccess(res, null, '删除成功')
  } catch (error) {
    logger.error('[ProductController] 删除产品失败', {
      productId: id,
      error: getErrorMessage(error)
    })
    sendServerError(res, error, '删除失败')
  }
}

