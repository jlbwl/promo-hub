import { beforeEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../PaymentCardService.js', () => cardMocks)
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

const existingUser = {
  id: 'u_old',
  phone: '13800001111',
  password: '',
  nickname: '老用户',
  teamName: '老团队',
  status: 'active',
  loginMethods: ['sms'],
  createdAt: '2026-01-01 00:00:00',
  updatedAt: '2026-01-01 00:00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  dataMocks.touchUserLastLogin.mockResolvedValue(undefined)
  dataMocks.updateUser.mockResolvedValue(undefined)
  cardMocks.createUserWithTeamCard.mockResolvedValue('新团队')
})

describe('短信登录', () => {
  it('新用户验证通过后建号建卡并标记 isNewUser', async () => {
    dataMocks.queryOne.mockResolvedValue(null)

    const result = await userService.smsLogin('13800001111', '123456', '新团队')

    expect(result.isNewUser).toBe(true)
    expect(cardMocks.createUserWithTeamCard).toHaveBeenCalledTimes(1)
    const input = cardMocks.createUserWithTeamCard.mock.calls[0][0]
    expect(input.rawTeamName).toBe('新团队')
    expect(result.user.phone).toBe('13800001111')
  })

  it('老账号登录直接返回，不重复建卡', async () => {
    dataMocks.queryOne
      .mockResolvedValueOnce(existingUser)
      .mockResolvedValueOnce({ ...existingUser })

    const result = await userService.smsLogin('13800001111', '123456')

    expect(result.isNewUser).toBe(false)
    expect(cardMocks.createUserWithTeamCard).not.toHaveBeenCalled()
  })
})
