import logger from '../utils/logger.js'
import { Request, Response } from 'express'
import { getErrorMessage, type CartItem } from '@promo/shared'
import { sendSuccess, sendError } from '../utils/response.js'
import { allowMemoryFallback } from '../config/env.js'
import { productTeamScopeService, shouldApplyTeamScope } from '../services/ProductTeamScopeService.js'
import {
  readCartItems,
  readCartItem,
  readCartByManagerId,
  readProduct,
  readUser,
  readManager,
  addToCart,
  removeFromCart,
  removeCartItems,
  isInCart,
  countCartItems,
} from '../data/index.js'

// H15：生产环境禁止把数据库失败静默降级为内存/本地文件（统一由 config/env 判定）

/**
 * 订单资源分配：收藏页与产品大厅同口径过滤。
 * 管理员/经理不过滤（后台需要看到全部），普通用户与访客按所属团队过滤。
 * 收藏条目保留产品快照，这里按 productId 批量判定可见性，不可见的整条不下发。
 */
async function filterCartByTeamScope(
  items: CartItem[],
  user: Request['user']
): Promise<CartItem[]> {
  if (items.length === 0 || !shouldApplyTeamScope(user?.role)) return items

  const teamName = await productTeamScopeService.resolveActorTeamName(user)
  const visibleIds = await productTeamScopeService.visibleProductIds(
    items.map((item) => item.productId),
    teamName
  )
  return items.filter((item) => visibleIds.has(item.productId))
}

/** 单个账户的收藏数量上限（防止无限收藏拖慢列表与徽标计数） */
const CART_ITEM_LIMIT = 200

/**
 * 购物车身份解析：
 * - user 角色：强制使用会话身份（防传他人 userId 越权）
 * - manager 角色：仅允许访问本团队用户；跨团队返回空，按参数缺失处理
 */
async function resolveCartUserId(req: Request, requested: unknown): Promise<string> {
  if (req.user?.role === 'user') return req.user.id
  if (req.user?.role === 'manager') {
    const target = requested as string
    if (!target) return ''
    // M11：经理只能读取本团队用户的购物车
    const [manager, targetUser] = await Promise.all([
      readManager(req.user.id),
      readUser(target),
    ])
    if (!manager || !targetUser) return ''
    return targetUser.teamName === manager.teamName ? target : ''
  }
  return requested as string
}

/**
 * 获取购物车列表
 * 查询指定用户的购物车项目列表
 * @param req - HTTP请求对象，包含用户ID（req.query.userId）
 * @param res - HTTP响应对象
 * @returns 购物车项目列表
 */
export const getCartItems = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = await resolveCartUserId(req, req.query.userId)
    if (!userId) {
      return sendError(res, '缺少用户ID', 400)
    }

    let items: CartItem[] = []
    try {
      items = await readCartItems(userId as string)
    } catch (dbError) {
      if (!allowMemoryFallback()) throw dbError
      logger.warn('[获取购物车] 数据库查询失败，尝试降级到内存存储:', { error: getErrorMessage(dbError) })
      const { readCartItems: memReadCart } = await import('../data-memory.js')
      items = await memReadCart(userId as string)
    }
    sendSuccess(res, await filterCartByTeamScope(items, req.user))
  } catch (error) {
    logger.error('[获取购物车] 最终错误:', { error: getErrorMessage(error) })
    if (!allowMemoryFallback()) {
      sendError(res, '获取购物车失败', 500, 500)
      return
    }
    sendSuccess(res, [])
  }
}

/**
 * 获取经理下所有购物车
 * 查询指定经理下所有主账户的购物车项目
 * @param req - HTTP请求对象，包含经理ID（req.query.managerId）
 * @param res - HTTP响应对象
 * @returns 购物车项目列表
 */
export const getManagerCart = async (req: Request, res: Response): Promise<void> => {
  try {
    // M11：经理只能查看自己的购物车汇总，忽略前端传入的 managerId；管理员仍可指定
    const managerId = req.user?.role === 'manager' ? req.user.id : req.query.managerId
    if (!managerId) {
      return sendError(res, '缺少经理ID', 400)
    }

    let items: CartItem[] = []
    try {
      items = await readCartByManagerId(managerId as string)
    } catch (dbError) {
      if (!allowMemoryFallback()) throw dbError
      logger.warn('[获取经理购物车] 数据库查询失败，尝试降级到内存存储:', { error: getErrorMessage(dbError) })
      const { readCartByManagerId: memReadCart } = await import('../data-memory.js')
      items = await memReadCart(managerId as string)
    }
    sendSuccess(res, items)
  } catch (error) {
    logger.error('[获取经理购物车] 最终错误:', { error: getErrorMessage(error) })
    if (!allowMemoryFallback()) {
      sendError(res, '获取购物车失败', 500, 500)
      return
    }
    sendSuccess(res, [])
  }
}

/**
 * 添加到购物车
 * 检查产品是否已在购物车中，将产品添加到购物车
 * @param req - HTTP请求对象，包含用户ID、产品ID、产品信息等
 * @param res - HTTP响应对象
 * @returns 添加结果
 */
export const addItemToCart = async (req: Request, res: Response): Promise<void> => {
  try {
    const { productId, optionLabel, redirectUrl } = req.body
    const userId = await resolveCartUserId(req, req.body.userId)
    if (!userId || !productId) {
      return sendError(res, '缺少必要参数', 400)
    }

    // 价格与产品信息以数据库为准：前端传来的 productName / productPrice / coverImage /
    // managerId 一律丢弃，避免收藏列表展示被篡改的价格或归属
    const product = await readProduct(productId as string)
    if (!product) {
      return sendError(res, '产品不存在', 404, 404)
    }
    if (product.status !== 'published') {
      return sendError(res, '该产品已下架', 400)
    }

    const cartItem = {
      userId,
      managerId: product.managerId || '',
      productId: product.id,
      productName: product.title,
      productPrice: product.price,
      coverImage: product.coverImage,
      optionLabel,
      redirectUrl,
    }

    // 返回新条目 id：前端收藏/取消收藏切换需要凭 id 调用 DELETE /cart/:id
    let addedItemId = ''
    try {
      const exists = await isInCart(userId, productId)
      if (exists) {
        return sendError(res, '该产品已在购物车中', 400)
      }
      const count = await countCartItems(userId)
      if (count >= CART_ITEM_LIMIT) {
        return sendError(res, `收藏数量已达上限（${CART_ITEM_LIMIT} 件），请先取消部分收藏`, 400)
      }
      addedItemId = await addToCart(cartItem)
    } catch (dbError) {
      if (!allowMemoryFallback()) throw dbError
      logger.warn('[添加购物车] 数据库失败，尝试降级到内存:', { error: getErrorMessage(dbError) })
      const { countCartItems: memCountCartItems, isInCart: memIsInCart, addToCart: memAddToCart } = await import('../data-memory.js')
      const exists = await memIsInCart(userId, productId)
      if (exists) {
        return sendError(res, '该产品已在购物车中', 400)
      }
      const count = await memCountCartItems(userId)
      if (count >= CART_ITEM_LIMIT) {
        return sendError(res, `收藏数量已达上限（${CART_ITEM_LIMIT} 件），请先取消部分收藏`, 400)
      }
      addedItemId = await memAddToCart(cartItem)
    }
    sendSuccess(res, { id: addedItemId }, '添加成功')
  } catch (error) {
    logger.error('[添加购物车] 最终错误:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '添加失败'), 500)
  }
}

/**
 * 从购物车移除
 */
export const removeItemFromCart = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = req.params.id as string

    // user 角色仅可移除自己名下的收藏条目
    if (req.user?.role === 'user') {
      const item = await readCartItem(id)
      if (!item || item.userId !== req.user.id) {
        return sendError(res, '条目不存在', 404)
      }
    }

    try {
      await removeFromCart(id)
    } catch (dbError) {
      logger.warn('[移除购物车] 数据库失败，尝试降级到内存:', { error: getErrorMessage(dbError) })
      const { removeFromCart: memRemoveFromCart } = await import('../data-memory.js')
      await memRemoveFromCart(id)
    }
    sendSuccess(res, null, '移除成功')
  } catch (error) {
    logger.error('[移除购物车] 最终错误:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '移除失败'), 500)
  }
}

/**
 * 批量移除收藏
 */
export const removeItemsFromCart = async (req: Request, res: Response): Promise<void> => {
  try {
    const rawIds = (req.body as { ids?: unknown })?.ids
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return sendError(res, '缺少必要参数', 400)
    }
    const ids = Array.from(new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.length > 0)))

    const userId = req.user?.role === 'user'
      ? req.user.id
      : (req.body as { userId?: string })?.userId
    if (!userId || ids.length === 0) {
      return sendError(res, '缺少必要参数', 400)
    }

    try {
      await removeCartItems(userId, ids)
    } catch (dbError) {
      if (!allowMemoryFallback()) throw dbError
      logger.warn('[批量移除购物车] 数据库失败，尝试降级到内存:', { error: getErrorMessage(dbError) })
      const { removeCartItems: memRemoveCartItems } = await import('../data-memory.js')
      await memRemoveCartItems(userId, ids)
    }
    sendSuccess(res, { removed: ids.length }, '移除成功')
  } catch (error) {
    logger.error('[批量移除购物车] 最终错误:', { error: getErrorMessage(error) })
    sendError(res, getErrorMessage(error, '移除失败'), 500)
  }
}

/**
 * 检查产品是否在购物车
 */
export const checkProductInCart = async (req: Request, res: Response): Promise<void> => {
  try {
    const { productId } = req.query
    const userId = await resolveCartUserId(req, req.query.userId)
    if (!userId || !productId) {
      return sendError(res, '缺少必要参数', 400)
    }

    let exists = false
    try {
      exists = await isInCart(userId as string, productId as string)
    } catch (dbError) {
      logger.warn('[检查购物车] 数据库失败，尝试降级到内存:', { error: getErrorMessage(dbError) })
      const { isInCart: memIsInCart } = await import('../data-memory.js')
      exists = await memIsInCart(userId as string, productId as string)
    }
    sendSuccess(res, { inCart: exists })
  } catch (error) {
    logger.error('[检查购物车] 最终错误:', { error: getErrorMessage(error) })
    sendSuccess(res, { inCart: false })
  }
}
