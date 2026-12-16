import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 注册/登录成功后的 lead_source 回写接入点。
 *
 * 关注三件事：
 * 1. 注册（短信新用户）与登录（短信老用户 / 密码登录）都会触发回写；
 * 2. 回写参数用的是东八区墙钟时间，不是 ISO 的 UTC；
 * 3. 回写抛错绝不影响注册/登录结果。
 */

const dataMocks = vi.hoisted(() => ({
  readUser: vi.fn(),
  readUserByPhone: vi.fn(),
  queryOne: vi.fn(),
  updateUser: vi.fn(),
  touchUserLastLogin: vi.fn(),
  deserialize: vi.fn((value: unknown) => value),
}))

const cardMocks = vi.hoisted(() => ({
  createUserWithTeamCard: vi.fn(),
}))

const leadMocks = vi.hoisted(() => ({
  backfillLeadRegisteredSafely: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../PaymentCardService.js', () => cardMocks)
vi.mock('../../internal/services/leads.js', () => leadMocks)
vi.mock('../TeamNameService.js', () => ({
  assertTeamNameAvailable: vi.fn(),
  normalizeTeamName: vi.fn((name?: string) => String(name ?? '').trim()),
}))
vi.mock('../../utils/password.js', () => ({
  hashPassword: vi.fn(async (value: string) => `hashed:${value}`),
  verifyPassword: vi.fn(async () => true),
}))
vi.mock('../../utils/sms.js', () => ({ verifySmsCode: vi.fn(() => true) }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { userService } from '../UserService.js'

const MYSQL_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

const existingUser = {
  id: 'u_old',
  phone: '13800001111',
  password: 'hashed:pw',
  nickname: '老用户',
  teamName: '老团队',
  status: 'active',
  loginMethods: ['sms'],
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  // 给一份合法密钥，让 phoneHash 能真正算出来（否则会降级为空串）
  process.env.INTERNAL_PHONE_HASH_KEY = Buffer.alloc(32, 7).toString('base64')
  dataMocks.touchUserLastLogin.mockResolvedValue(undefined)
  dataMocks.updateUser.mockResolvedValue(undefined)
  cardMocks.createUserWithTeamCard.mockResolvedValue('新团队')
  leadMocks.backfillLeadRegisteredSafely.mockResolvedValue(undefined)
})

describe('注册/登录的 lead_source 回写', () => {
  it('短信新用户注册成功后按 phoneHash + 新 userId 回写', async () => {
    dataMocks.queryOne.mockResolvedValue(null)

    const result = await userService.smsLogin('13800001111', '123456')

    expect(result.isNewUser).toBe(true)
    expect(leadMocks.backfillLeadRegisteredSafely).toHaveBeenCalledTimes(1)
    const input = leadMocks.backfillLeadRegisteredSafely.mock.calls[0][0]
    expect(input.promoUserId).toBe(result.user.id)
    expect(input.phoneHash).toMatch(/^[a-f0-9]{64}$/)
    // 东八区墙钟，不能是带 Z 的 UTC
    expect(input.registeredAt).toMatch(MYSQL_DATETIME)
  })

  it('老用户短信登录同样回写，沿用账号 createdAt 作为注册时间', async () => {
    dataMocks.queryOne
      .mockResolvedValueOnce(existingUser)
      .mockResolvedValueOnce({ ...existingUser })

    const result = await userService.smsLogin('13800001111', '123456')

    expect(result.isNewUser).toBe(false)
    expect(leadMocks.backfillLeadRegisteredSafely).toHaveBeenCalledTimes(1)
    const input = leadMocks.backfillLeadRegisteredSafely.mock.calls[0][0]
    expect(input.promoUserId).toBe('u_old')
    expect(input.registeredAt).toBe('2026-01-01 00:00:00')
  })

  it('密码登录成功也会回写', async () => {
    dataMocks.readUserByPhone.mockResolvedValue(existingUser)

    await userService.login('13800001111', 'pw')

    expect(leadMocks.backfillLeadRegisteredSafely).toHaveBeenCalledTimes(1)
    const input = leadMocks.backfillLeadRegisteredSafely.mock.calls[0][0]
    expect(input.promoUserId).toBe('u_old')
    expect(input.registeredAt).toBe('2026-01-01 00:00:00')
  })

  it('回写异常不影响登录成功', async () => {
    leadMocks.backfillLeadRegisteredSafely.mockRejectedValue(new Error('db down'))
    dataMocks.readUserByPhone.mockResolvedValue(existingUser)

    const user = await userService.login('13800001111', 'pw')

    expect(user.id).toBe('u_old')
  })
})
