/**
 * UserService - 用户业务逻辑层
 * 负责处理用户相关的所有业务逻辑，包括注册、登录、密码管理等
 */
import { ErrorCode, throwBadRequest, throwNotFound, throwConflict, throwUnauthorized, throwForbidden, getErrorMessage } from '@promo/shared'
import { hashPassword, verifyPassword } from '../utils/password.js'
import { verifySmsCode } from '../utils/sms.js'
import { readUser, readUserByPhone, type UserRow, queryOne, updateUser as updateUserData, touchUserLastLogin, deserialize } from '../data/index.js'
import { formatMySQLDateTime } from '../data/utils.js'
import { withTransaction } from '../db.js'
import logger from '../utils/logger.js'
import { maskPhone } from '../utils/phone.js'
import {
  assertTeamNameAvailable,
  normalizeTeamName,
} from './TeamNameService.js'
import { createUserWithTeamCard } from './PaymentCardService.js'
import { buildRegisteredPayload, writeEventTx } from './eventOutbox.js'
import { hashPhone, PHONE_HASH_KEY_ID } from '../internal/phone/hash.js'
import { normalizePhone } from '../internal/phone/normalize.js'
import { backfillLeadRegisteredSafely } from '../internal/services/leads.js'

/**
 * 渠道账本回写用的手机号哈希：与 lead_source 同一算法、同一 keyId。
 * 算不出来就返回空串（回写内部会整体跳过），注册/登录不因此失败。
 */
function phoneHashOf(phone: string): string {
  const normalized = normalizePhone(phone)
  if (!normalized.ok) return ''
  try {
    return hashPhone(normalized.value)
  } catch (e) {
    logger.warn('phoneHash 计算失败，跳过渠道账本回写', { error: getErrorMessage(e) })
    return ''
  }
}

/** 对外返回的安全用户信息（不包含密码），形状与 data 层 UserRow 一致 */
export interface SafeUser {
  id: string
  phone?: string
  nickname?: string
  teamName?: string
  role?: string
  status?: string
  alipayUserId?: string
  wechatOpenId?: string
  createdAt?: string
  updatedAt?: string
  [key: string]: unknown
}

/** 用户信息更新数据 */
export interface UserUpdateData {
  phone?: string
  nickname?: string
  teamName?: string
  [key: string]: unknown
}

/**
 * 用户服务接口
 */
export interface UserService {
  /**
   * 注册用户
   */
  registerUser(userData: {
    phone: string
    password: string
    nickname?: string
    teamName?: string
  }): Promise<SafeUser>

  /**
   * 密码登录
   */
  login(phone: string, password: string): Promise<SafeUser>

  /**
   * 获取用户信息
   */
  getUserById(userId: string): Promise<SafeUser>

  /**
   * 更新用户信息
   */
  updateUser(userId: string, updateData: UserUpdateData): Promise<SafeUser>

  /**
   * 禁用用户并清理购物车/登录态（资金记录保留）
   * B6：管理端删除与状态变更共用同一事务边界
   */
  disableUserAndPurge(userId: string): Promise<void>

  /**
   * 短信验证码登录/注册
   * 验证短信验证码，新用户自动注册，老用户直接登录
   * @returns 用户信息（不包含密码）和是否为新用户
   */
  smsLogin(
    phone: string,
    code: string,
    teamName?: string
  ): Promise<{ user: SafeUser; isNewUser: boolean }>
}

export const userService: UserService = {
  async registerUser(userData) {
    const { phone, password, nickname, teamName } = userData

    if (!/^1[3-9]\d{9}$/.test(phone)) {
      throwBadRequest('手机号格式不正确', ErrorCode.INVALID_PHONE)
    }

    if (password.length < 6) {
      throwBadRequest('密码长度不能少于6位')
    }

    // H14：唯一性校验与写入均使用单行 SQL，避免全表读取/回写
    const existingPhone = await queryOne<{ id: string }>(
      'SELECT id FROM users WHERE phone = ? LIMIT 1',
      [phone]
    )
    if (existingPhone) {
      throwConflict('该手机号已注册', ErrorCode.USER_ALREADY_EXISTS)
    }

    const now = new Date().toISOString()
    const hashedPassword = await hashPassword(password)
    const normalizedTeamName = normalizeTeamName(teamName)
    const user = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      phone,
      password: hashedPassword,
      nickname: nickname || `用户${phone.slice(-4)}`,
      teamName: normalizedTeamName,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    // 注册与建卡同事务：手填名冲突 409；未填名用手机号（冲突自动加后缀）
    user.teamName = await createUserWithTeamCard({ user, rawTeamName: teamName })

    const { password: _, ...safeUser } = user
    return safeUser
  },

  async login(phone: string, password: string) {
    // B6：定点查询，避免全表读取
    const found = await readUserByPhone(phone)
    const user = found && found.status === 'active' ? found : null
    if (!user) {
      throwUnauthorized('手机号或密码错误，或账号已被禁用', ErrorCode.INVALID_CREDENTIALS)
    }

    if (!user.password) {
      throwUnauthorized('手机号或密码错误，或账号已被禁用', ErrorCode.INVALID_CREDENTIALS)
    }
    const passwordValid = await verifyPassword(password, user.password)
    if (!passwordValid) {
      throwUnauthorized('手机号或密码错误，或账号已被禁用', ErrorCode.INVALID_CREDENTIALS)
    }

    // 登录成功补一次渠道账本（幂等：已回写过的行整行跳过，不覆盖首次 registeredAt）
    try {
      await backfillLeadRegisteredSafely({
        phoneHash: phoneHashOf(phone),
        promoUserId: user.id,
        registeredAt: formatMySQLDateTime(user.createdAt) || formatMySQLDateTime(new Date()) || '',
      })
    } catch (e) {
      logger.warn('[lead_source] 回写调用异常（不影响登录）', {
        userId: user.id,
        error: getErrorMessage(e),
      })
    }

    const { password: _, ...safeUser } = user
    return safeUser
  },

  async disableUserAndPurge(userId: string) {
    // 停用账号并清理登录凭证与购物车；orders / commissions 保留用于对账与审计
    await withTransaction(async (conn) => {
      await conn.query(
        "UPDATE users SET status = 'disabled', updatedAt = NOW() WHERE id = ?",
        [userId]
      )
      await conn.query('DELETE FROM cart WHERE userId = ?', [userId])
    })
  },

  async getUserById(userId: string) {
    // B6：定点查询，避免整表读取后 find
    const user = await readUser(userId)

    if (!user) {
      throwNotFound('用户不存在', ErrorCode.USER_NOT_FOUND)
    }

    const { password: _, ...safeUser } = user
    return safeUser
  },

  async updateUser(userId, updateData) {
    // H14：单行读取 + 单行更新，避免全表回写
    const existing = await readUser(userId)
    if (!existing) {
      throwNotFound('用户不存在', ErrorCode.USER_NOT_FOUND)
    }

    if (updateData.phone) {
      const existingPhone = await queryOne<{ id: string }>(
        'SELECT id FROM users WHERE phone = ? AND id <> ? LIMIT 1',
        [updateData.phone, userId]
      )
      if (existingPhone) {
        throwConflict('该手机号已被使用')
      }
    }

    if (updateData.teamName) {
      // 与注册/改名同一口径：大小写、首尾空格归一化后再判重
      updateData.teamName = await assertTeamNameAvailable(updateData.teamName, {
        excludeOwnerId: userId,
      })
    }

    await updateUserData(userId, {
      ...updateData,
    })

    const updated = await readUser(userId)
    if (!updated) {
      throwNotFound('用户不存在', ErrorCode.USER_NOT_FOUND)
    }
    const { password: _, ...safeUser } = updated
    return safeUser
  },

  async smsLogin(
    phone: string,
    code: string,
    teamName?: string
  ) {
    const valid = await verifySmsCode('user-login', phone, code)
    if (!valid) {
      throwBadRequest('验证码错误或已过期', ErrorCode.CODE_EXPIRED)
    }

    let user = await queryOne<UserRow>('SELECT * FROM users WHERE phone = ?', [phone])
    let isNewUser = false

    if (!user) {
      isNewUser = true
      logger.info('Creating new user via SMS', { phone: maskPhone(phone) })

      const now = new Date().toISOString()
      const normalizedTeamName = normalizeTeamName(teamName)
      const newUser = {
        id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        phone,
        password: '',
        nickname: `用户${phone.slice(-4)}`,
        teamName: normalizedTeamName,
        status: 'active',
        loginMethods: ['sms'],
        createdAt: now,
        updatedAt: now,
      } as UserRow
      // 手机号哈希与 lead_source 同一算法、同一 keyId，注册后才能真正匹配到线索。
      // 哈希只是事件的关联键：密钥缺失/非法时降级为空，绝不能让注册失败。
      const phoneHash = phoneHashOf(phone)
      if (phoneHash) {
        newUser.phoneHash = phoneHash
        newUser.phoneHashKeyId = PHONE_HASH_KEY_ID
      }
      // 建号与建卡同事务：手填名冲突 409；未填名用手机号（冲突自动加后缀）
      newUser.teamName = await createUserWithTeamCard({
        user: newUser,
        rawTeamName: teamName,
        // 注册事实与建号同事务写入发件箱，供 AI 获客系统按 seq 游标拉取做渠道 ROI。
        // payload 不含手机号（PII 不出 promo），growth 侧用 phoneHash 对齐。
        onCreated: async (conn) => {
          await writeEventTx(conn, {
            eventType: 'user.registered',
            aggregateId: newUser.id,
            // phoneHash 让 growth 把"注册"回填到对应线索；无哈希时不带该字段（而非 null）。
            // 时间必须是东八区墙钟：growth 按无时区文本解析，传 toISOString() 的 UTC 会整体早 8 小时
            payload: buildRegisteredPayload({
              userId: newUser.id,
              registeredAt: formatMySQLDateTime(new Date()) || now,
              phoneHash,
              phoneHashKeyId: PHONE_HASH_KEY_ID,
            }),
          })
        },
      })
      user = newUser
      logger.info('New user created via SMS', { userId: user.id })
    } else {
      // H3：短信登录必须校验账号状态，避免禁用账号通过短信重新获得会话
      if (user.status !== 'active') {
        throwForbidden('账号已禁用', ErrorCode.FORBIDDEN)
      }
      logger.debug('Updating existing user loginMethods', { userId: user.id })
      const loginMethods = deserialize<string>(user.loginMethods)
      const newLoginMethods = Array.isArray(loginMethods) ? loginMethods : ['sms']
      if (!newLoginMethods.includes('sms')) {
        newLoginMethods.push('sms')
      }
      await updateUserData(user.id, { loginMethods: newLoginMethods })
      const refreshed = await queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [user.id])
      if (!refreshed) {
        throwNotFound('用户不存在', ErrorCode.USER_NOT_FOUND)
      }
      user = refreshed
      user.loginMethods = newLoginMethods
      logger.info('User loginMethods updated', { userId: user.id })
    }

    const finalUser = user!
    try {
      await touchUserLastLogin(finalUser.id)
    } catch (e) {
      logger.warn('Update lastLoginAt failed', { userId: finalUser.id, error: getErrorMessage(e) })
    }

    // 老用户登录同样补一次：老线索可能在注册时还没有回写能力（幂等，已注册则整行跳过）
    try {
      await backfillLeadRegisteredSafely({
        phoneHash: phoneHashOf(phone),
        promoUserId: finalUser.id,
        registeredAt: formatMySQLDateTime(finalUser.createdAt) || formatMySQLDateTime(new Date()) || '',
      })
    } catch (e) {
      logger.warn('[lead_source] 回写调用异常（不影响登录）', {
        userId: finalUser.id,
        error: getErrorMessage(e),
      })
    }

    const { password: _, ...safeUser } = finalUser
    return { user: safeUser, isNewUser }
  },
}


