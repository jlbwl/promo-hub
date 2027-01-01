import crypto from 'crypto'
import { Request, Response } from 'express'
import { AppError, getErrorMessage, PHONE_PATTERN, type Manager } from '@promo/shared'
import { sendSuccess, sendError } from '../utils/response.js'
import { withTransaction, queryOne } from '../db.js'
import {
  readManagers,
  readManager,
  readManagerByPhone,
  readUsers,
  insertManager,
  updateManager,
  readPublisherProfileByManagerId,
  type UserRow,
} from '../data/index.js'
import { generateTokens, revokeAllRefreshTokens } from '../middleware/auth.js'
import { sendSmsCode } from '../utils/sms.js'
import { generateSmsCode, saveSmsCode, verifySmsCode, deleteSmsCode } from '../utils/sms.js'
import { resolveSmsSendScene } from '../utils/smsScene.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail, maskPhone } from '../utils/auditDetail.js'
import {
  getManagerDeletionBlockers,
  formatDeletionBlockedMessage,
  type DeletionBlocker,
} from '../services/DeletionGuardService.js'
import logger from '../utils/logger.js'
import { hashPassword, verifyPassword } from '../utils/password.js'
import { renameTeamName } from '../services/TeamNameService.js'
import { managerService } from '../services/ManagerService.js'
import { getCacheService } from '../services/cache/index.js'

// 代维护票据：管理端校验渠道经理密码后签发，经理端凭票换取登录态。
// 票据一次性、60 秒内有效，只存在于缓存中，不进入 URL 日志之外的持久存储。
const IMPERSONATE_TICKET_PREFIX = 'manager_impersonate:'
const IMPERSONATE_TICKET_TTL = 60
const IMPERSONATE_TICKET_PATTERN = /^[a-f0-9]{48}$/

/** 经理状态展示文案 */
const managerStatusLabel = (status?: string): string => (status === 'active' ? '启用' : status ? '禁用' : '-')

/**
 * 入驻审核未通过（待审核 / 已驳回 / 无启用态渠道账号）时短信登录的统一提示。
 * 产品要求明确告知申请人卡在哪一步，因此不再沿用旧的静默成功/验证码错误口径。
 */
export const MANAGER_NOT_APPROVED_MESSAGE = '暂未通过入驻审核，请稍后再试'

// ============================================
// 经理信息操作
// ============================================

/**
 * 获取经理列表
 * 返回所有渠道经理的基本信息（不包含密码）
 * @param _req - HTTP请求对象
 * @param res - HTTP响应对象
 * @returns 经理列表
 */
export const getManagers = async (req: Request, res: Response): Promise<void> => {
  const managers = await readManagers()
  // 管理端「经理」口径默认排除团队放单（Q9 已决策），需要时用 ?accountType 显式筛选
  const accountType = String((req.query as { accountType?: unknown })?.accountType ?? '').trim()
  const visibleManagers =
    accountType === 'all'
      ? managers
      : managers.filter((m: Manager) =>
          accountType === 'publisher'
            ? m.accountType === 'publisher'
            : m.accountType !== 'publisher'
        )
  // 剔除密码哈希后再返回
  const safeManagers = visibleManagers.map(({ password: _pw, ...m }: Manager) => m)

  // 附带删除可用性：由服务端判定是否仍有有效业务数据（前端仅用于置灰与说明）
  let blockers = new Map<string, DeletionBlocker[]>()
  try {
    blockers = await getManagerDeletionBlockers(visibleManagers.map((m: Manager) => m.id))
  } catch (error) {
    logger.error('[getManagers] 关联业务数据统计失败', { error: getErrorMessage(error) })
  }

  sendSuccess(
    res,
    safeManagers.map((m: Manager) => {
      const related = blockers.get(m.id) || []
      return {
        ...m,
        deleteBlocked: related.length > 0,
        deleteBlockedReason: related.length > 0
          ? formatDeletionBlockedMessage('渠道', m.teamName || m.name || m.id, related)
          : '',
      }
    }),
    'success'
  )
}

/**
 * 获取单个经理信息
 * 根据经理ID查询详细信息（不包含密码）
 * @param req - HTTP请求对象，包含经理ID（req.params.id）
 * @param res - HTTP响应对象
 * @returns 经理详细信息
 */
export const getManagerById = async (req: Request, res: Response): Promise<void> => {
  const managerId = req.params.id as string
  const manager = await readManager(managerId)
  
  if (!manager) {
    return sendError(res, '经理不存在', 404)
  }

  const { password: _, ...safeManager } = manager
  sendSuccess(res, safeManager, 'success')
}

/**
 * 添加经理（创建新渠道经理账号）
 * 验证渠道名称唯一性，加密密码，保存经理信息
 * @param req - HTTP请求对象，包含渠道名称、密码、手机号等信息
 * @param res - HTTP响应对象
 * @returns 新创建的经理信息
 */
export const createManager = async (req: Request, res: Response): Promise<void> => {
  try {
    logger.info('[createManager] Starting manager creation', { teamName: req.body.teamName, phone: maskPhone(req.body.phone) })

    const managers = await readManagers()
    const { teamName, password, phone } = req.body

    if (!teamName || !password) {
      logger.warn('[createManager] Missing required fields', { teamName: !!teamName, password: !!password })
      return sendError(res, '渠道名称和密码不能为空', 400)
    }

    if (managers.find((m: Manager) => m.teamName === teamName)) {
      logger.warn('[createManager] Manager teamName already exists', { teamName })
      return sendError(res, '该渠道名称已存在', 409)
    }

    let users: UserRow[] = []
    try {
      users = await readUsers()
    } catch (err) {
      logger.warn('[createManager] Failed to read users, skipping duplicate check', { error: err })
      // 如果读取用户失败，跳过这个检查
    }

    if (users.length > 0 && users.find((u: UserRow) => u.teamName === teamName)) {
      logger.warn('[createManager] User teamName already exists', { teamName })
      return sendError(res, '该团队名称已存在', 409)
    }

    const now = new Date().toISOString()
    const hashedPassword = await hashPassword(password)
    const manager = {
      id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      username: teamName,
      password: hashedPassword,
      name: teamName,
      teamName,
      phone: phone || '',
      role: 'manager',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }

    logger.info('[createManager] Inserting manager into database', { managerId: manager.id, teamName })
    await insertManager(manager)
    logger.info('[createManager] Manager inserted successfully', { managerId: manager.id })

    // 创建经理与删除经理保持对称审计；不记录密码或哈希
    await logAdminOperation(req, {
      operationType: 'create',
      targetType: 'manager',
      targetId: manager.id,
      targetName: teamName,
      detail: buildAuditDetail({
        summary: `创建渠道经理「${teamName}」`,
        meta: {
          经理ID: manager.id,
          渠道名称: teamName,
          手机号: maskPhone(manager.phone),
          初始角色: '渠道经理',
          初始状态: '启用',
        },
      }),
    })

    const { password: _, ...safeManager } = manager
    sendSuccess(res, safeManager, '添加成功')
  } catch (error) {
    logger.error('[createManager] Failed to create manager', { error: getErrorMessage(error), stack: error instanceof Error ? error.stack : undefined })
    sendError(res, '添加渠道失败: ' + getErrorMessage(error), 500)
  }
}

/**
 * 删除经理（同时下架其所有产品，转移佣金数据给管理后台）
 */
export const deleteManagerWithCascade = async (req: Request, res: Response): Promise<void> => {
  // 验证码从请求体读取：URL 会进入访问日志与代理日志，一次性凭据不能出现在 query 中
  const smsCode = (req.body as { smsCode?: string } | undefined)?.smsCode
  
  const adminInfo = req.user
  if (!adminInfo?.phone) {
    return sendError(res, '未登录', 401)
  }
  
  if (!smsCode || !(await verifySmsCode('admin-delete', adminInfo.phone, smsCode))) {
    return sendError(res, '验证码错误或已过期', 400)
  }
  
  const managerId = req.params.id as string
  const manager = await readManager(managerId)
  if (!manager) {
    return sendError(res, '经理不存在', 404)
  }
  const managerName = manager.name || ''

  // 只有没有任何有效业务数据时才允许删除，否则只能启用/禁用（服务端强制校验）
  let related: DeletionBlocker[] = []
  try {
    related = (await getManagerDeletionBlockers([managerId])).get(managerId) || []
  } catch (error) {
    logger.error('[deleteManagerWithCascade] 关联业务数据校验失败', { error: getErrorMessage(error) })
    return sendError(res, '校验关联业务数据失败，请稍后重试', 500)
  }
  if (related.length > 0) {
    return sendError(
      res,
      formatDeletionBlockedMessage('渠道', manager.teamName || managerName || managerId, related),
      400
    )
  }

  // 时间字段统一由数据库 NOW() 生成，避免 ISO 字符串写入 DATETIME 报错
  await withTransaction(async (conn) => {
    await conn.execute('DELETE FROM managers WHERE id = ?', [managerId])

    const [productResult] = await conn.execute(
      'UPDATE products SET status = ?, updatedAt = NOW() WHERE managerId = ? AND status = ?',
      ['offline', managerId, 'published']
    )
    const offlineCount = (productResult as { affectedRows?: number }).affectedRows || 0

    const [orderResult] = await conn.execute(
      'UPDATE orders SET transferredFromManager = ?, transferredAt = NOW(), managedBy = ? WHERE managerId = ? AND status IN (?, ?, ?)',
      [managerName, 'admin', managerId, 'pending', 'approved', 'pending_payment']
    )
    const transferredOrders = (orderResult as { affectedRows?: number }).affectedRows || 0
    
    return { offlineCount, transferredOrders }
  })
  
  await logAdminOperation(req, {
    operationType: 'delete',
    targetType: 'manager',
    targetId: managerId,
    targetName: managerName || managerId,
    reason: '管理员删除渠道经理',
    detail: '已删除经理账号、下架其产品并转移相关订单'
  })

  sendSuccess(res, null, `删除成功，已下架 ${(manager as { productCount?: number }).productCount || 0} 个产品，转移订单至管理后台`)
}

/**
 * 更新经理（启用/禁用时联动产品状态）
 */
export const updateManagerById = async (req: Request, res: Response): Promise<void> => {
  // H14：单行读取/更新，避免全表回写
  const managerId = req.params.id as string
  const existing = await readManager(managerId)
  if (!existing) {
    return sendError(res, '经理不存在', 404)
  }

  const now = new Date().toISOString()
  // 白名单更新：仅允许修改状态，防止 mass assignment 覆盖密码等凭证字段
  const newStatus = req.body?.status
  if (newStatus !== 'active' && newStatus !== 'inactive') {
    return sendError(res, '无效的状态值', 400)
  }
  const oldStatus = existing.status
  const updatedManager = {
    ...existing,
    status: newStatus,
    id: existing.id,
    updatedAt: now,
  }

  // B6：状态更新与禁用联动下架收敛到 service 的单一事务
  await managerService.updateManagerStatus(managerId, newStatus)

  const { password: _, ...safeManager } = updatedManager
  const oldStatusLabel = managerStatusLabel(oldStatus)
  const newStatusLabel = managerStatusLabel(newStatus)
  await logAdminOperation(req, {
    operationType: 'update',
    targetType: 'manager',
    targetId: updatedManager.id,
    targetName: updatedManager.name || updatedManager.teamName || updatedManager.id,
    detail: buildAuditDetail({
      summary: `状态更新：${oldStatusLabel} → ${newStatusLabel}${newStatus === 'inactive' ? '（并下架其已上架产品）' : ''}`,
      changes: [
        { field: 'status', label: '状态', from: oldStatusLabel, to: newStatusLabel },
      ],
    }),
  })
  sendSuccess(res, safeManager, '更新成功')
}

/**
 * 更新经理团队名称
 *
 * 与阶段 1 口径一致：撞名直接 409，不再把同名 users 一并改名（那等于合并团队）。
 * 经理 name/username 跟随团队名称同步；历史订单与收款信息卡由 renameTeamName 同事务更新。
 */
export const updateManagerTeamName = async (req: Request, res: Response): Promise<void> => {
  try {
    const managerId = req.params.id as string
    const { teamName, newTeamName } = req.body
    const finalTeamName = teamName || newTeamName

    logger.info('[updateManagerTeamName] Starting update', { managerId, teamName, newTeamName, finalTeamName })

    if (!finalTeamName) {
      sendError(res, '渠道名称不能为空', 400)
      return
    }

    // H14：单行读取经理 + 单行更新，避免全表回写
    const existingManager = await readManager(managerId)
    if (!existingManager) {
      sendError(res, '经理不存在', 404)
      return
    }

    const oldTeamName = existingManager.teamName || ''

    // 统一走 TeamNameService：归一化 + 跨表/注册表/卡片校验 + 事务内同步
    const savedName = await renameTeamName(
      {
        ownerId: managerId,
        ownerType: 'manager',
        oldName: oldTeamName,
        newName: finalTeamName,
      },
      async (conn, name) => {
        await conn.query(
          'UPDATE managers SET name = ?, username = ?, updatedAt = NOW() WHERE id = ?',
          [name, name, managerId]
        )
      }
    )

    // 返回更新后的经理信息
    const { password: _, ...safeManager } = {
      ...existingManager,
      teamName: savedName,
      name: savedName,
    }
    logger.info('[updateManagerTeamName] Update successful', { managerId, finalTeamName: savedName })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'manager',
      targetId: managerId,
      targetName: safeManager.name || savedName,
      detail: buildAuditDetail({
        summary: `团队名称：${oldTeamName || '-'} → ${savedName}`,
        changes: [
          { field: 'teamName', label: '团队名称', from: oldTeamName, to: savedName },
        ],
      }),
    })
    sendSuccess(res, safeManager, '更新成功')
  } catch (error) {
    if (error instanceof AppError) {
      sendError(res, error.message, error.code, error.statusCode)
      return
    }
    logger.error('[updateManagerTeamName] Failed to update team name', { error: getErrorMessage(error) })
    sendError(res, '更新失败: ' + getErrorMessage(error), 500)
  }
}

/**
 * 更新渠道手机号
 *
 * 渠道尚未接入真实渠道，由管理端代维护：仅允许管理员直接修改手机号。
 * 手机号是渠道登录凭证的一部分，需做格式校验与唯一性校验（migration 0049 唯一索引）。
 */
export const updateManagerPhone = async (req: Request, res: Response): Promise<void> => {
  try {
    const managerId = req.params.id as string
    const rawPhone = (req.body as { phone?: unknown } | undefined)?.phone
    const phone = typeof rawPhone === 'string' ? rawPhone.trim() : ''

    if (!phone) {
      sendError(res, '手机号不能为空', 400)
      return
    }
    if (!PHONE_PATTERN.test(phone)) {
      sendError(res, '请输入正确的手机号', 400)
      return
    }

    const existingManager = await readManager(managerId)
    if (!existingManager) {
      sendError(res, '经理不存在', 404)
      return
    }

    // 唯一性校验：排除自身，避免把号码改成其他渠道已占用的号码
    const occupied = await queryOne<{ id: string }>(
      'SELECT id FROM managers WHERE phone = ? AND id <> ? LIMIT 1',
      [phone, managerId]
    )
    if (occupied) {
      sendError(res, '该手机号已被其他渠道使用', 409)
      return
    }

    const oldPhone = existingManager.phone || ''
    await updateManager(managerId, { phone })

    const { password: _, ...safeManager } = { ...existingManager, phone }
    logger.info('[updateManagerPhone] Update successful', { managerId, phone: maskPhone(phone) })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: 'manager',
      targetId: managerId,
      targetName: existingManager.teamName || existingManager.name || managerId,
      detail: buildAuditDetail({
        summary: `手机号：${maskPhone(oldPhone) || '-'} → ${maskPhone(phone)}`,
        changes: [
          { field: 'phone', label: '手机号', from: maskPhone(oldPhone) || '-', to: maskPhone(phone) },
        ],
      }),
    })
    sendSuccess(res, safeManager, '更新成功')
  } catch (error) {
    const err = error as { code?: string; errno?: number }
    // 并发改号仍可能撞上唯一索引，转成明确的业务提示而非 500
    if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) {
      sendError(res, '该手机号已被其他渠道使用', 409)
      return
    }
    logger.error('[updateManagerPhone] Failed to update', { error: getErrorMessage(error) })
    sendError(res, '更新失败: ' + getErrorMessage(error), 500)
  }
}

// ============================================
// 登录相关
// ============================================

/**
 * 经理密码登录
 */
export const managerLogin = async (req: Request, res: Response): Promise<void> => {
  const { phone, password } = req.body
  if (!phone || !password) {
    return sendError(res, '手机号和密码不能为空', 400)
  }

  const manager = await readManagerByPhone(phone)
  if (!manager || manager.status !== 'active') {
    return sendError(res, '手机号或密码错误，或账号已被禁用', 401)
  }

  const passwordValid = await verifyPassword(password, manager.password as string)
  if (!passwordValid) {
    return sendError(res, '手机号或密码错误，或账号已被禁用', 401)
  }
  
  const user = {
    id: manager.id,
    phone: manager.phone,
    role: 'manager' as const,
    accountType: manager.accountType === 'publisher' ? ('publisher' as const) : ('manager' as const),
    nickname: manager.name,
    teamName: manager.teamName,
  }
  const tokens = await generateTokens(user)
  
  const { password: _, ...safeManager } = manager
  sendSuccess(res, { token: tokens.token, refreshToken: tokens.refreshToken, manager: safeManager }, '登录成功')
}

/**
 * 管理后台代维护：校验渠道经理登录密码后签发一次性票据
 *
 * 密码校验在服务端完成，票据只保存经理 ID，不含任何令牌；
 * 经理端凭票据换取登录态（见 exchangeImpersonateTicket），避免令牌出现在 URL 中。
 */
export const impersonateManager = async (req: Request, res: Response): Promise<void> => {
  const managerId = req.params.id as string
  const password = (req.body as { password?: string } | undefined)?.password
  if (!password) {
    return sendError(res, '请输入渠道经理登录密码', 400)
  }

  const manager = await readManager(managerId)
  if (!manager) {
    return sendError(res, '经理不存在', 404)
  }
  if (manager.status !== 'active') {
    return sendError(res, '该渠道已被禁用，无法进入经理后台', 400)
  }

  const passwordValid = await verifyPassword(password, manager.password as string)
  if (!passwordValid) {
    return sendError(res, '登录密码错误', 400)
  }

  const ticket = crypto.randomBytes(24).toString('hex')
  await getCacheService().set(
    `${IMPERSONATE_TICKET_PREFIX}${ticket}`,
    { managerId: manager.id },
    IMPERSONATE_TICKET_TTL
  )

  const managerLabel = manager.teamName || manager.name || manager.id
  await logAdminOperation(req, {
    operationType: 'view',
    targetType: 'manager',
    targetId: manager.id,
    targetName: managerLabel,
    reason: '管理员验证渠道经理登录密码后进入经理后台代维护',
    detail: buildAuditDetail({
      summary: `代维护登录：以渠道经理「${managerLabel}」身份进入经理后台`,
      meta: {
        经理ID: manager.id,
        渠道名称: managerLabel,
        手机号: maskPhone(manager.phone),
        票据有效期: `${IMPERSONATE_TICKET_TTL}秒`,
      },
    }),
  })

  sendSuccess(res, { ticket, expiresIn: IMPERSONATE_TICKET_TTL }, '验证成功')
}

/**
 * 经理端凭一次性票据换取登录态（代维护入口）
 *
 * 票据校验后立即删除，保证只能用一次；换取时再次确认账号仍然存在且启用。
 */
export const exchangeImpersonateTicket = async (req: Request, res: Response): Promise<void> => {
  const ticket = (req.body as { ticket?: string } | undefined)?.ticket
  if (!ticket || !IMPERSONATE_TICKET_PATTERN.test(ticket)) {
    return sendError(res, '代维护凭证无效或已过期，请重新从管理后台进入', 400)
  }

  const cacheService = getCacheService()
  const cacheKey = `${IMPERSONATE_TICKET_PREFIX}${ticket}`
  const record = await cacheService.get<{
    managerId?: string
    scope?: 'publisher'
    userId?: string
  }>(cacheKey)
  // 一次性票据：无论后续校验结果如何都先删除，避免重放
  await cacheService.delete(cacheKey)

  if (!record?.managerId) {
    return sendError(res, '代维护凭证无效或已过期，请重新从管理后台进入', 400)
  }

  const manager = await readManager(record.managerId)
  if (!manager || manager.status !== 'active') {
    return sendError(res, '账号已被删除或禁用，无法进入', 401)
  }

  // 团队放单票据：换取时二次校验「该 manager 仍是该 user 的启用态放单身份」，
  // 避免停用后旧票据仍能换出工作台会话（方案 §6.2 关键安全约束 2）。
  if (record.scope === 'publisher') {
    const profile = await readPublisherProfileByManagerId(manager.id)
    if (
      manager.accountType !== 'publisher' ||
      !profile ||
      profile.status !== 'active' ||
      (record.userId && profile.userId !== record.userId)
    ) {
      return sendError(res, '放单资格已停用或不存在，无法进入工作台', 403)
    }
  }

  const tokens = await generateTokens({
    id: manager.id,
    phone: manager.phone,
    role: 'manager',
    accountType: manager.accountType === 'publisher' ? 'publisher' : 'manager',
    nickname: manager.name,
    teamName: manager.teamName,
  })

  const { password: _, ...safeManager } = manager
  sendSuccess(res, { token: tokens.token, refreshToken: tokens.refreshToken, manager: safeManager }, '登录成功')
}

/**
 * 经理短信验证码发送
 */
export const sendManagerSmsCode = async (req: Request, res: Response): Promise<void> => {
  const { phone } = req.body
  if (!phone || !/^1[3-9]\d{9}$/.test(phone)) {
    return sendError(res, '请输入正确的手机号', 400)
  }

  const scene = resolveSmsSendScene(req)
  const manager = await readManagerByPhone(phone)
  if (!manager || manager.status !== 'active') {
    // 入驻审核未通过（待审核 / 已驳回 / 无启用态渠道账号）：拒绝发码并明确告知，
    // 不再静默返回成功，避免申请人误以为验证码已发送
    return sendError(res, MANAGER_NOT_APPROVED_MESSAGE, 403)
  }

  const code = generateSmsCode()
  await saveSmsCode(scene, phone, code)

  const result = await sendSmsCode(phone, code)
  if (!result.success) {
    logger.error('Manager SMS code send failed', { scene, phone: maskPhone(phone), reason: result.message })
    await deleteSmsCode(scene, phone)
    return sendError(res, '验证码发送失败，请稍后重试', 500)
  }
  sendSuccess(res, null, '验证码已发送')
}

/**
 * 经理短信验证码登录
 */
export const managerSmsLogin = async (req: Request, res: Response): Promise<void> => {
  const { phone, code } = req.body
  if (!phone || !code) {
    return sendError(res, '手机号和验证码不能为空', 400)
  }

  // 先拦截未通过入驻审核的号码：不校验验证码，直接返回明确提示
  const manager = await readManagerByPhone(phone)
  if (!manager || manager.status !== 'active') {
    return sendError(res, MANAGER_NOT_APPROVED_MESSAGE, 403)
  }

  const valid = await verifySmsCode('manager-login', phone, code)
  if (!valid) {
    return sendError(res, '验证码错误或已过期', 400)
  }

  const user = {
    id: manager.id,
    phone: manager.phone,
    role: 'manager' as const,
    accountType: manager.accountType === 'publisher' ? ('publisher' as const) : ('manager' as const),
    nickname: manager.name,
    teamName: manager.teamName,
  }
  const tokens = await generateTokens(user)
  
  const { password: _, ...safeManager } = manager
  sendSuccess(res, { token: tokens.token, refreshToken: tokens.refreshToken, manager: safeManager }, '登录成功')
}

/**
 * 通过经理ID验证身份
 */
export const verifyManagerById = async (req: Request, res: Response): Promise<void> => {
  const manager = await readManager(req.params.id as string)
  if (!manager) {
    return sendError(res, '账号已被删除', 401)
  }
  if (manager.status !== 'active') {
    return sendError(res, '账号已被禁用', 401)
  }
  sendSuccess(res, { valid: true }, 'ok')
}

/**
 * 经理：通过短信验证码修改密码
 */
export const setManagerPassword = async (req: Request, res: Response): Promise<void> => {
  const { phone, code, password } = req.body
  if (!phone || !code || !password) {
    return sendError(res, '缺少参数', 400)
  }
  if (password.length < 6) {
    return sendError(res, '密码长度至少6位', 400)
  }

  const valid = await verifySmsCode('manager-password', phone, code)
  if (!valid) {
    return sendError(res, '验证码错误或已过期', 400)
  }

  // H14：按手机号单行查询 + 单行更新密码
  const existing = await queryOne<Manager>(
    'SELECT * FROM managers WHERE phone = ? LIMIT 1',
    [phone]
  )
  if (!existing) {
    return sendError(res, '经理不存在', 404)
  }

  const hashedPassword = await hashPassword(password)
  await updateManager(existing.id, { password: hashedPassword })

  // 改密后吊销该账号已签发的全部 refresh token（旧会话最长保留 1 小时 access token 有效期）
  await revokeAllRefreshTokens('manager', existing.id)

  sendSuccess(res, null, '密码修改成功')
}
