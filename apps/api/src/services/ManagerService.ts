/**
 * ManagerService - 经理业务逻辑层
 * 负责处理渠道经理相关的所有业务逻辑，包括注册、登录、产品管理、订单审核等
 */
import {
  readManagers,
  insertManager,
  updateManager,
  deleteManager,
  readProducts,
  readOrders,
} from '../data/index.js'
import { throwNotFound, throwBadRequest, throwUnauthorized, type OrderStats, type Product } from '@promo/shared'
import { withTransaction } from '../db.js'
import { hashPassword, verifyPassword } from '../utils/password.js'
import {
  assertTeamNameAvailable,
  ensureValidTeamName,
  withTeamNameReservation,
} from './TeamNameService.js'

/** 对外返回的安全经理信息（不包含密码），形状与 data 层 Manager 行一致 */
export interface SafeManager {
  id: string
  name?: string
  phone?: string
  avatar?: string
  role?: string
  status?: string
  teamName?: string
  managerId?: string
  username?: string
  totalCommission?: number
  managedUserCount?: number
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

/** 创建经理入参 */
export interface ManagerCreateData {
  teamName: string
  password: string
  phone?: string
  name?: string
}

/** 更新经理入参 */
export interface ManagerUpdateData {
  teamName?: string
  password?: string
  phone?: string
  name?: string
  status?: string
}

/**
 * 经理服务接口
 */
export interface ManagerService {
  /**
   * 获取经理列表
   */
  getManagers(): Promise<SafeManager[]>

  /**
   * 获取单个经理信息
   */
  getManagerById(managerId: string): Promise<SafeManager>

  /**
   * 创建经理
   */
  createManager(managerData: ManagerCreateData): Promise<SafeManager>

  /**
   * 经理登录
   */
  login(teamName: string, password: string): Promise<SafeManager>

  /**
   * 更新经理信息
   */
  updateManager(managerId: string, updateData: ManagerUpdateData): Promise<SafeManager>

  /**
   * 更新经理状态并联动下架其产品（同一事务）
   * B6：管理端两个入口共用同一事务边界
   */
  updateManagerStatus(managerId: string, status: string): Promise<void>

  /**
   * 删除经理
   */
  deleteManager(managerId: string): Promise<void>

  /**
   * 获取经理的产品列表
   */
  getManagerProducts(managerId: string): Promise<Product[]>

  /**
   * 获取经理的订单统计
   */
  getManagerStats(managerId: string): Promise<OrderStats>
}

/**
 * 经理服务实现
 */
export const managerService: ManagerService = {
  /**
   * 获取经理列表
   * 返回所有渠道经理的基本信息（不包含密码）
   * @returns 经理列表
   */
  async getManagers() {
    const managers = await readManagers()
    // 返回不包含密码的经理信息
    return managers.map((m) => {
      const { password: _, ...safeManager } = m
      return safeManager
    })
  },

  /**
   * 获取单个经理信息
   * 根据经理ID查询详细信息（不包含密码）
   * @param managerId - 经理ID
   * @returns 经理详细信息
   * @throws 经理不存在时抛出错误
   */
  async getManagerById(managerId) {
    const managers = await readManagers()
    const manager = managers.find((m) => m.id === managerId)

    if (!manager) {
      throwNotFound('经理不存在')
    }

    const { password: _, ...safeManager } = manager
    return safeManager
  },

  /**
   * 创建经理
   * 验证渠道名称唯一性，加密密码，保存经理信息
   * @param managerData - 经理数据
   * @returns 新创建的经理信息
   * @throws 渠道名称为空、已存在、团队名称已被用户使用时抛出错误
   */
  async createManager(managerData) {
    const { teamName, password, phone, name } = managerData

    // 验证必填字段
    if (!teamName || !password) {
      throwBadRequest('渠道名称和密码不能为空')
    }

    // 渠道名与团队名共用命名空间：归一化后跨表 + 注册表校验
    const normalizedTeamName = ensureValidTeamName(teamName)
    await assertTeamNameAvailable(normalizedTeamName)

    // 创建经理
    const now = new Date().toISOString()
    const hashedPassword = await hashPassword(password)
    const manager = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      username: normalizedTeamName,
      password: hashedPassword,
      name: name || normalizedTeamName,
      teamName: normalizedTeamName,
      phone: phone || '',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    // 名称与注册表同事务占用，并发重名只会有一个成功
    await withTeamNameReservation(normalizedTeamName, 'manager', manager.id, (conn) =>
      insertManager(manager, conn)
    )

    const { password: _, ...safeManager } = manager
    return safeManager
  },

  /**
   * 经理登录
   * 验证渠道名称和密码
   * @param teamName - 渠道名称
   * @param password - 密码
   * @returns 登录经理信息（不包含密码）
   * @throws 渠道名称或密码错误时抛出错误
   */
  async login(teamName, password) {
    const managers = await readManagers()
    const manager = managers.find(
      (m) => m.teamName === teamName && m.status === 'active'
    )

    if (!manager) {
      throwUnauthorized('渠道名称或密码错误')
    }

    // 验证密码
    const passwordValid = await verifyPassword(password, manager.password as string)
    if (!passwordValid) {
      throwUnauthorized('渠道名称或密码错误')
    }

    const { password: _, ...safeManager } = manager
    return safeManager
  },

  /**
   * 更新经理信息
   * @param managerId - 经理ID
   * @param updateData - 更新数据
   * @returns 更新后的经理信息
   * @throws 经理不存在时抛出错误
   */
  async updateManager(managerId, updateData) {
    const managers = await readManagers()
    const index = managers.findIndex((m) => m.id === managerId)

    if (index === -1) {
      throwNotFound('经理不存在')
    }

    // 如果更新了渠道名称，按统一口径归一化并检查唯一性（含 users 与注册表）
    if (updateData.teamName) {
      updateData.teamName = await assertTeamNameAvailable(updateData.teamName, {
        excludeOwnerId: managerId,
      })
    }

    // 如果更新了密码，进行加密
    if (updateData.password) {
      updateData.password = await hashPassword(updateData.password)
    }

    // 更新经理
    await updateManager(managerId, updateData)

    const updated = await this.getManagerById(managerId)
    return updated
  },

  /**
   * 更新经理状态并联动下架其产品（同一事务）
   * @param managerId - 经理ID
   * @param status - 目标状态（active 以外的值都会触发产品下架）
   */
  async updateManagerStatus(managerId, status) {
    await withTransaction(async (conn) => {
      await conn.query(
        'UPDATE managers SET status = ?, updatedAt = NOW() WHERE id = ?',
        [status, managerId]
      )
      if (status !== 'active') {
        await conn.query(
          "UPDATE products SET status = 'offline', updatedAt = NOW() WHERE managerId = ? AND status = 'published'",
          [managerId]
        )
      }
    })
  },

  /**
   * 删除经理
   * @param managerId - 经理ID
   * @throws 经理不存在时抛出错误
   */
  async deleteManager(managerId) {
    const managers = await readManagers()
    const manager = managers.find((m) => m.id === managerId)

    if (!manager) {
      throwNotFound('经理不存在')
    }

    await deleteManager(managerId)
  },

  /**
   * 获取经理的产品列表
   * @param managerId - 经理ID
   * @returns 该经理创建的产品列表
   */
  async getManagerProducts(managerId) {
    const products = await readProducts()
    return products.filter((p) => p.managerId === managerId)
  },

  /**
   * 获取经理的订单统计
   * @param managerId - 经理ID
   * @returns 订单统计数据
   */
  async getManagerStats(managerId) {
    const orders = await readOrders()
    const managerOrders = orders.filter((o) => o.managerId === managerId)

    return {
      total: managerOrders.length,
      pending: managerOrders.filter((o) => o.status === 'pending').length,
      approved: managerOrders.filter((o) => o.status === 'approved').length,
      pendingPayment: managerOrders.filter((o) => o.status === 'pending_payment').length,
      settled: managerOrders.filter((o) => o.status === 'settled').length,
      settledAmount: managerOrders
        .filter((o) => o.status === 'settled')
        .reduce((sum, o) => sum + (Number(o.productPrice) || 0), 0),
      rejected: managerOrders.filter((o) => o.status === 'rejected').length,
    }
  },
}
