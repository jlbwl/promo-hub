import { Request, Response, NextFunction } from 'express'
import { sendSuccess, AppError, ErrorCode, HttpStatus, asyncHandler } from '../utils/response.js'
import logger from '../utils/logger.js'
import { maskPhone } from '../utils/phone.js'
import { queryOne, type UserRow } from '../data/index.js'
import { hashPassword } from '../utils/password.js'
import { normalizeTeamName } from '../services/TeamNameService.js'
import { createUserWithTeamCard } from '../services/PaymentCardService.js'

/**
 * 用户注册
 * 验证手机号格式和密码强度，检查手机号和团队名称唯一性
 * @param req - HTTP请求对象，包含手机号、密码、昵称、团队名称
 * @param res - HTTP响应对象
 * @returns 新用户信息
 */
export const registerUser = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { phone, password, nickname, teamName } = req.body

    // 输入验证
    if (!phone || !password) {
      throw new AppError('手机号和密码不能为空', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    if (!/^1[3-9]\d{9}$/.test(phone)) {
      throw new AppError('手机号格式不正确', ErrorCode.INVALID_PHONE, HttpStatus.BAD_REQUEST)
    }

    if (password.length < 6) {
      throw new AppError('密码长度不能少于6位', ErrorCode.BAD_REQUEST, HttpStatus.BAD_REQUEST)
    }

    // 检查重复注册（H14：单行查询，避免全表回写）
    const existingPhone = await queryOne<{ id: string }>(
      'SELECT id FROM users WHERE phone = ? LIMIT 1',
      [phone]
    )
    if (existingPhone) {
      // 防枚举：已注册与注册成功必须返回完全一致的响应，否则该接口可被批量探测手机号。
      // 已注册时不覆盖密码、不建新号，仅返回中性提示。
      sendSuccess(res, null, '注册请求已受理，请使用手机号和密码登录')
      return
    }

    // 创建用户：注册与建卡同事务（手填名冲突 409；未填名用手机号，冲突自动加后缀）
    const now = new Date().toISOString()
    const hashedPassword = await hashPassword(password)
    const normalizedTeamName = normalizeTeamName(teamName)
    const user: UserRow = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      phone,
      password: hashedPassword,
      nickname: nickname || `用户${phone.slice(-4)}`,
      teamName: normalizedTeamName,
      role: 'user',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    user.teamName = await createUserWithTeamCard({ user, rawTeamName: teamName })

    logger.info('New user registered', { userId: user.id, phone: maskPhone(user.phone) })
    sendSuccess(res, null, '注册请求已受理，请使用手机号和密码登录')
  }
)
