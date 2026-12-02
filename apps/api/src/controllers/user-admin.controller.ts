import { Request, Response, NextFunction } from 'express'
import type { Manager } from '@promo/shared'
import { getErrorMessage } from '@promo/shared'
import { sendSuccess, AppError, ErrorCode, HttpStatus, asyncHandler } from '../utils/response.js'
import logger from '../utils/logger.js'
import { maskPhone } from '../utils/phone.js'
import { parsePage, parsePageSize } from '../utils/pagination.js'
import {
  readUsers,
  readUsersPaged,
  updateUser,
  readManagers,
  type UserRecord,
} from '../data/index.js'
import { verifySmsCode } from '../utils/sms.js'
import { revokeAllEmployeeSessions } from '../middleware/auth.js'
import { logAdminOperation } from '../utils/auditLog.js'
import { buildAuditDetail } from '../utils/auditDetail.js'
import {
  getUserDeletionBlockers,
  formatDeletionBlockedMessage,
  type DeletionBlocker,
} from '../services/DeletionGuardService.js'
import { renameTeamName } from '../services/TeamNameService.js'
import { userService } from '../services/UserService.js'
import { managerService } from '../services/ManagerService.js'

/** 状态展示文案 */
const statusLabel = (status?: string): string => (status === 'active' ? '启用' : status ? '禁用' : '-')

/**
 * B5：状态白名单。仅接受明确语义的启用/禁用值，其余一律 400，
 * 避免 'inactive' / '0' 等字符串被 truthiness 反转成启用。
 */
function normalizeUserStatus(raw: unknown): 'active' | 'disabled' {
  if (raw === 'active' || raw === true || raw === 1 || raw === '1') return 'active'
  if (raw === 'disabled' || raw === 'inactive' || raw === false || raw === 0 || raw === '0') {
    return 'disabled'
  }
  throw new AppError('无效的状态值', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
}

// ============================================
// 管理后台用户管理
// ============================================

/**
 * 获取用户列表
 */
export const getUsers = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { page = '1', pageSize = '10', status, keyword, teamName } = req.query
    const pageNum = parsePage(page)
    const pageSizeNum = parsePageSize(pageSize)

    const result = await readUsersPaged({
      status: status !== undefined && status !== '' ? Number(status) : undefined,
      keyword: keyword as string,
      teamName: teamName as string,
      page: pageNum,
      pageSize: pageSizeNum,
    })

    const list = result.list.map((u: UserRecord) => ({
      id: u.id,
      name: u.nickname,
      phone: u.phone,
      teamName: u.teamName || '',
      status: u.status === 'active' ? 1 : 0,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt ?? null,
    }))

    // 附带删除可用性：由服务端判定是否仍有有效业务数据（前端仅用于置灰与说明）
    let blockers = new Map<string, DeletionBlocker[]>()
    try {
      blockers = await getUserDeletionBlockers(list.map(item => item.id))
    } catch (error) {
      logger.error('[getUsers] 关联业务数据统计失败', { error: getErrorMessage(error) })
    }

    sendSuccess(res, {
      list: list.map(item => {
        const related = blockers.get(item.id) || []
        return {
          ...item,
          deleteBlocked: related.length > 0,
          deleteBlockedReason: related.length > 0
            ? formatDeletionBlockedMessage('团队', item.teamName || item.name || item.phone || item.id, related)
            : '',
        }
      }),
      total: result.total,
      page: pageNum,
      pageSize: pageSizeNum,
    }, 'success')
  }
)

/**
 * 获取单个用户详情
 */
export const getUserById = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const userId = req.params.id

    const managers = await readManagers()
    const manager = managers.find((m: Manager) => m.id === userId)
    if (manager) {
      return sendSuccess(res, {
        id: manager.id,
        name: manager.name,
        phone: manager.phone,
        teamName: manager.teamName || '',
        role: 'manager',
        status: manager.status === 'active' ? 1 : 0,
        createdAt: manager.createdAt,
      }, 'success')
    }

    const users = await readUsers()
    const user = users.find((u: UserRecord) => u.id === userId)
    if (user) {
      return sendSuccess(res, {
        id: user.id,
        name: user.nickname,
        phone: user.phone,
        teamName: user.teamName || '',
        status: user.status === 'active' ? 1 : 0,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt ?? null,
      }, 'success')
    }

    throw new AppError('用户不存在', ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND)
  }
)

/**
 * 删除用户
 */
export const deleteUser = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    // 验证码从请求体读取：URL 会进入访问日志与代理日志，一次性凭据不能出现在 query 中
    const smsCode = (req.body as { smsCode?: string } | undefined)?.smsCode

    if (!smsCode) {
      throw new AppError('验证码不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    const adminInfo = req.user
    if (!adminInfo || !adminInfo.phone) {
      throw new AppError('未登录', ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED)
    }

    // 验证短信验证码（验证后自动失效，确保一次性使用）
    const valid = await verifySmsCode(adminInfo.phone, smsCode)
    if (!valid) {
      throw new AppError('验证码错误、已过期或已被使用', ErrorCode.CODE_EXPIRED, HttpStatus.BAD_REQUEST)
    }
    // 注意：verifySmsCode 内部已自动删除验证码，无需再次调用 deleteSmsCode

    // 检查用户是否存在
    const userId = req.params.id as string
    const users = await readUsers()
    const targetUser = users.find((u: UserRecord) => u.id === userId)
    if (!targetUser) {
      throw new AppError('用户不存在', ErrorCode.USER_NOT_FOUND, HttpStatus.NOT_FOUND)
    }

    // 只有没有任何有效业务数据时才允许删除，否则只能启用/禁用（服务端强制校验）
    const related = (await getUserDeletionBlockers([userId])).get(userId) || []
    if (related.length > 0) {
      throw new AppError(
        formatDeletionBlockedMessage('团队', targetUser.teamName || targetUser.nickname || targetUser.phone || userId, related),
        ErrorCode.BAD_REQUEST,
        HttpStatus.BAD_REQUEST
      )
    }

    // 执行删除前先失效该主账户名下所有员工会话，避免删除瞬间仍有员工在用旧 token
    await revokeAllEmployeeSessions(userId)
    await deleteUserById(userId)
    await logAdminOperation(req, {
      operationType: 'delete',
      targetType: 'user',
      targetId: userId,
      targetName: targetUser.nickname || targetUser.phone || userId,
      reason: '管理员删除用户',
      detail: '已停用该用户账号并清理员工账号；订单与佣金等资金记录保留，不再物理删除',
    })

    logger.info('User deleted', { userId, deletedBy: maskPhone(adminInfo.phone) })
    sendSuccess(res, null, '删除成功')
  }
)

async function deleteUserById(userId: string): Promise<void> {
  // H6：不再物理删除资金记录。停用账号并清理员工登录凭证，
  // orders / commissions 保留用于对账、审计与纠纷举证
  await userService.disableUserAndPurge(userId)
}

/**
 * 切换用户状态
 */
export const updateUserStatus = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { status: rawStatus } = req.body
    const userId = req.params.id as string
    const status = normalizeUserStatus(rawStatus)

    let managers = await readManagers()
    const mgrIdx = managers.findIndex((m: Manager) => m.id === userId)
    if (mgrIdx !== -1) {
      // P1-4：禁用经理时同时下架其产品；B6 统一交给 service 内的单一事务
      await managerService.updateManagerStatus(userId, status)
      logger.info('Manager status updated', { managerId: userId, status })
      const oldStatusLabel = statusLabel(managers[mgrIdx].status)
      const newStatusLabel = status === 'active' ? '启用' : '禁用'
      await logAdminOperation(req, {
        operationType: 'update',
        targetType: 'manager',
        targetId: userId,
        targetName: managers[mgrIdx].name || managers[mgrIdx].teamName || userId,
        detail: buildAuditDetail({
          summary: `状态更新：${oldStatusLabel} → ${newStatusLabel}${status === 'disabled' ? '（并下架其已上架产品）' : ''}`,
          changes: [
            { field: 'status', label: '状态', from: oldStatusLabel, to: newStatusLabel },
          ],
        }),
      })
      return sendSuccess(res, null, '更新成功')
    }

    let users = await readUsers()
    const usrIdx = users.findIndex((u: UserRecord) => u.id === userId)
    if (usrIdx !== -1) {
      // 定点更新，避免全量读改写
      await updateUser(userId, { status })
      // 禁用/冻结主账户：立即失效其名下所有员工会话（access + refresh）
      if (status === 'disabled') {
        await revokeAllEmployeeSessions(userId)
      }
      logger.info('User status updated', { userId, status })
      const oldStatusLabel = statusLabel(users[usrIdx].status)
      const newStatusLabel = status === 'active' ? '启用' : '禁用'
      await logAdminOperation(req, {
        operationType: 'update',
        targetType: 'user',
        targetId: userId,
        targetName: users[usrIdx].nickname || users[usrIdx].phone || userId,
        detail: buildAuditDetail({
          summary: `状态更新：${oldStatusLabel} → ${newStatusLabel}`,
          changes: [
            { field: 'status', label: '状态', from: oldStatusLabel, to: newStatusLabel },
          ],
        }),
      })
      return sendSuccess(res, null, '更新成功')
    }

    throw new AppError('用户不存在', ErrorCode.USER_NOT_FOUND, HttpStatus.NOT_FOUND)
  }
)

/**
 * 修改用户团队名称
 */
export const updateUserTeamName = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { teamName } = req.body
    const userId = req.params.id as string

    if (!teamName) {
      throw new AppError('团队名称不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    let users = await readUsers()
    let managers = await readManagers()

    const usrIdx = users.findIndex((u: UserRecord) => u.id === userId)
    const mgrIdx = managers.findIndex((m: Manager) => m.id === userId)

    if (usrIdx === -1 && mgrIdx === -1) {
      throw new AppError('用户不存在', ErrorCode.USER_NOT_FOUND, HttpStatus.NOT_FOUND)
    }

    const oldTeamName = usrIdx !== -1
      ? users[usrIdx].teamName || ''
      : managers[mgrIdx].teamName || ''
    const targetName = usrIdx !== -1
      ? users[usrIdx].nickname || users[usrIdx].phone
      : managers[mgrIdx].name || managers[mgrIdx].teamName

    // 统一走 TeamNameService：归一化 + 跨表/注册表校验 + 事务内同步
    // 历史订单 teamName 与收款信息卡 groupName 一并更新，撞名直接拒绝（不合并）
    const newTeamName = await renameTeamName({
      ownerId: userId,
      ownerType: usrIdx !== -1 ? 'user' : 'manager',
      oldName: oldTeamName,
      newName: teamName,
    })

    logger.info('User team name updated', { userId, teamName: newTeamName })
    await logAdminOperation(req, {
      operationType: 'update',
      targetType: usrIdx !== -1 ? 'user' : 'manager',
      targetId: userId,
      targetName: targetName || userId,
      detail: buildAuditDetail({
        summary: `团队名称：${oldTeamName || '-'} → ${newTeamName}`,
        changes: [
          { field: 'teamName', label: '团队名称', from: oldTeamName, to: newTeamName },
        ],
      }),
    })
    sendSuccess(res, null, '更新成功')
  }
)
