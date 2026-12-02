import { Request, Response, NextFunction } from 'express'
import { getErrorMessage, type Product } from '@promo/shared'
import { queryOne, type UserRow } from '../data/index.js'
import type { OrderRow } from '../data-memory.js'
import type { AuthUser } from './auth.js'
import logger from '../utils/logger.js'
import { sendError } from '../utils/response.js'

// 轻量行类型：仅声明调用点实际消费的字段（列查询用）
interface ManagerIdRow {
  managerId?: string
}

interface TeamNameRow {
  teamName?: string
}

declare global {
  namespace Express {
    interface Request {
      resourceOwnerId?: string
    }
  }
}

// 资源类型定义
export type ResourceType = 'product' | 'manager' | 'user' | 'order' | 'category'

// 操作类型
export type ActionType = 'read' | 'create' | 'update' | 'delete' | 'list'

// 资源权限检查结果
export interface ResourcePermissionResult {
  hasPermission: boolean
  message?: string
  resourceOwnerId?: string
}

// 资源权限检查配置
export interface ResourcePermissionConfig {
  resourceType: ResourceType
  resourceIdParam?: string // URL参数中的资源ID字段名，如 'id'
  action: ActionType
  getOwnerId?: (resource: unknown) => string | null // 获取资源所有者ID的函数
  adminOverride?: boolean // 管理员是否可以跳过检查
  allowPublic?: boolean // 是否允许公开访问
}

/**
 * 资源级权限验证中间件
 * 验证当前用户是否有权限操作指定资源
 */
export const resourcePermission = (config: ResourcePermissionConfig) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user
      
      if (!user) {
        sendError(res, '未登录或会话已过期', 401)
        return
      }

      // 管理员跳过权限检查（如果配置了）
      if (config.adminOverride && user.role === 'admin') {
        logger.info('[ResourcePermission] 管理员权限，跳过资源检查', {
          userId: user.id,
          role: user.role,
          resourceType: config.resourceType,
          action: config.action
        })
        next()
        return
      }

      // 获取资源ID
      const resourceId = (config.resourceIdParam
        ? req.params[config.resourceIdParam]
        : req.params.id) as string
      
      // 如果是列表操作，直接跳过
      if (config.action === 'list') {
        next()
        return
      }
      
      // 其他操作需要资源ID
      if (!resourceId) {
        logger.warn('[ResourcePermission] 缺少资源ID', {
          userId: user.id,
          resourceType: config.resourceType,
          action: config.action
        })
        sendError(res, '缺少资源ID参数', 400)
        return
      }

      // 检查资源权限
      const result = await checkResourcePermission(user, resourceId, config)
      
      if (result.hasPermission) {
        // 将资源所有者ID附加到请求上，方便后续使用
        ;req.resourceOwnerId = result.resourceOwnerId
        next()
      } else {
        logger.warn('[ResourcePermission] 资源权限验证失败', {
          userId: user.id,
          role: user.role,
          resourceType: config.resourceType,
          resourceId,
          action: config.action,
          reason: result.message
        })
        sendError(res, result.message || '您没有权限操作此资源', 403)
      }
    } catch (error) {
      logger.error('[ResourcePermission] 权限检查出错', {
        error: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined
      })
      sendError(res, '权限验证时出错', 500)
    }
  }
}

/**
 * 检查用户是否有权限访问资源
 */
async function checkResourcePermission(
  user: AuthUser,
  resourceId: string,
  config: ResourcePermissionConfig
): Promise<ResourcePermissionResult> {
  // 管理员总是有权限
  if (user.role === 'admin') {
    return { hasPermission: true }
  }

  // 根据资源类型进行不同的权限检查
  switch (config.resourceType) {
    case 'product':
      return await checkProductPermission(user, resourceId, config.action)
    
    case 'manager':
      return await checkManagerPermission(user, resourceId, config.action)
    
    case 'user':
      return await checkUserPermission(user, resourceId, config.action)
    
    case 'order':
      return await checkOrderPermission(user, resourceId, config.action)
    
    case 'category':
      // 分类通常是公开的，只有管理员可以修改
      if (config.action === 'read' || config.action === 'list') {
        return { hasPermission: true }
      }
      return { hasPermission: (user.role as AuthUser['role']) === 'admin', message: '只有管理员可以操作分类' }
    
    default:
      return { hasPermission: false, message: '未知的资源类型' }
  }
}

/**
 * 产品权限检查
 */
async function checkProductPermission(
  user: AuthUser,
  productId: string,
  action: ActionType
): Promise<ResourcePermissionResult> {
  if (!productId) {
    // 列表操作，manager只能看自己的，user可以看所有已发布的
    return { hasPermission: true }
  }

  // 获取产品信息
  const product = await queryOne<Product>('SELECT * FROM products WHERE id = ?', [productId])
  if (!product) {
    return { hasPermission: false, message: '产品不存在' }
  }

  // 读操作：manager可以看自己的，user/employee（员工子账户，隶属主账户）可以看所有已发布的
  if (action === 'read') {
    if (user.role === 'manager' && product.managerId === user.id) {
      return { hasPermission: true, resourceOwnerId: product.managerId }
    }
    if ((user.role === 'user' || user.role === 'employee') && product.status === 'published') {
      return { hasPermission: true, resourceOwnerId: product.managerId }
    }
    return { hasPermission: false, message: '您没有权限查看此产品' }
  }

  // 写操作：只有产品所有者（manager）可以操作
  if (user.role === 'manager' && product.managerId === user.id) {
    return { hasPermission: true, resourceOwnerId: product.managerId }
  }

  return { hasPermission: false, message: '您没有权限操作此产品' }
}

/**
 * 经理权限检查
 */
async function checkManagerPermission(
  user: AuthUser,
  managerId: string,
  _action: ActionType
): Promise<ResourcePermissionResult> {
  // 只有管理员或经理自己可以操作
  if (user.role === 'admin') {
    return { hasPermission: true }
  }
  
  if (user.role === 'manager' && user.id === managerId) {
    return { hasPermission: true, resourceOwnerId: managerId }
  }

  return { hasPermission: false, message: '您没有权限操作此经理资源' }
}

/**
 * 用户权限检查
 */
async function checkUserPermission(
  user: AuthUser,
  userId: string,
  action: ActionType
): Promise<ResourcePermissionResult> {
  // 管理员可以操作所有用户
  if (user.role === 'admin') {
    return { hasPermission: true }
  }

  // 2.4：用户资料的写操作（改名/删除等）只允许管理员。
  // 团队名当前跨 users/managers 全局唯一，经理分支在正常数据下不可达；
  // 一旦为兼容历史脏数据放宽唯一性，update=read 会让经理直接拿到用户改名权。
  // 读操作仍保留归属判断（用户本人 / 同团队经理）。
  if (action !== 'read' && action !== 'list') {
    return { hasPermission: false, message: '只有管理员可以修改用户资料' }
  }

  // 经理可以操作自己团队的用户
  if (user.role === 'manager') {
    const targetUser = await queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [userId])
    // M21：JWT 中不含 teamName，需按当前经理 ID 实时查团队名再比较
    const manager = await queryOne<TeamNameRow>('SELECT teamName FROM managers WHERE id = ?', [user.id])
    // B5：空 teamName 不做归属匹配（否则所有无团队用户会互相可见）
    const targetTeam = (targetUser?.teamName || '').trim()
    const managerTeam = (manager?.teamName || '').trim()
    if (targetTeam && managerTeam && targetTeam === managerTeam) {
      return { hasPermission: true, resourceOwnerId: user.id }
    }
    return { hasPermission: false, message: '您没有权限操作此用户' }
  }

  // 用户只能操作自己
  if (user.role === 'user' && user.id === userId) {
    return { hasPermission: true, resourceOwnerId: user.id }
  }

  return { hasPermission: false, message: '您没有权限操作此用户资源' }
}

/**
 * 订单权限检查
 */
async function checkOrderPermission(
  user: AuthUser,
  orderId: string,
  _action: ActionType
): Promise<ResourcePermissionResult> {
  if (!orderId) {
    // 列表操作
    return { hasPermission: true }
  }

  const order = await queryOne<OrderRow>('SELECT * FROM orders WHERE id = ?', [orderId])
  if (!order) {
    return { hasPermission: false, message: '订单不存在' }
  }

  // 管理员可以操作所有订单
  if (user.role === 'admin') {
    return { hasPermission: true }
  }

  // 经理可以操作自己团队的订单
  if (user.role === 'manager') {
    // B5：归属统一以 orders.managerId 判定；仅历史缺失值时回退产品归属
    let ownerId: string | undefined = order.managerId
    if (!ownerId) {
      const product = await queryOne<ManagerIdRow>('SELECT managerId FROM products WHERE id = ?', [order.productId])
      ownerId = product?.managerId
    }
    if (ownerId && ownerId === user.id) {
      return { hasPermission: true, resourceOwnerId: user.id }
    }
    return { hasPermission: false, message: '您没有权限操作此订单' }
  }

  // 用户只能操作自己的订单
  if (user.role === 'user' && order.userId === user.id) {
    return { hasPermission: true, resourceOwnerId: user.id }
  }

  return { hasPermission: false, message: '您没有权限操作此订单' }
}

/**
 * 直接在服务层使用的资源权限检查函数
 * 不经过中间件时，可以在服务代码中直接调用
 */
export const ResourcePermissionChecker = {
  /**
   * 检查产品权限
   */
  async checkProduct(
    userId: string,
    userRole: string,
    productId: string,
    action: ActionType = 'read'
  ): Promise<{ allowed: boolean; message?: string; product?: Product }> {
    if (userRole === 'admin') {
      return { allowed: true }
    }

    const product = await queryOne<Product>('SELECT * FROM products WHERE id = ?', [productId])
    if (!product) {
      return { allowed: false, message: '产品不存在' }
    }

    if (action === 'read') {
      if (userRole === 'manager' && product.managerId === userId) {
        return { allowed: true, product }
      }
      // employee 为员工子账户，隶属主账户，与主用户同权查看已发布产品
      if ((userRole === 'user' || userRole === 'employee') && product.status === 'published') {
        return { allowed: true, product }
      }
      return { allowed: false, message: '您没有权限查看此产品' }
    }

    // 写操作
    if (userRole === 'manager' && product.managerId === userId) {
      return { allowed: true, product }
    }

    return { allowed: false, message: '您没有权限操作此产品' }
  },

  /**
   * 检查用户权限
   */
  async checkUser(
    userId: string,
    userRole: string,
    targetUserId: string,
    action: ActionType = 'read'
  ): Promise<{ allowed: boolean; message?: string; user?: UserRow | null }> {
    if (userRole === 'admin') {
      return { allowed: true }
    }

    // 2.4：与中间件保持一致，用户资料的写操作只允许管理员
    if (action !== 'read' && action !== 'list') {
      return { allowed: false, message: '只有管理员可以修改用户资料' }
    }

    if (userRole === 'manager') {
      const targetUser = await queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [targetUserId])
      if (!targetUser) {
        return { allowed: false, message: '用户不存在' }
      }
      const manager = await queryOne<TeamNameRow>('SELECT teamName FROM managers WHERE id = ?', [userId])
      // B5：空 teamName 不做归属匹配
      const targetTeam = (targetUser.teamName || '').trim()
      const managerTeam = (manager?.teamName || '').trim()
      if (targetTeam && managerTeam && targetTeam === managerTeam) {
        return { allowed: true, user: targetUser }
      }
      return { allowed: false, message: '您没有权限操作此用户' }
    }

    if (userRole === 'user' && userId === targetUserId) {
      const targetUser = await queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [targetUserId])
      return { allowed: true, user: targetUser }
    }

    return { allowed: false, message: '您没有权限操作此用户' }
  }
}
