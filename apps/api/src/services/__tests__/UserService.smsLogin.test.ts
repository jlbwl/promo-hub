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

const referralMocks = vi.hoisted(() => ({
  onUserCreatedTx: vi.fn(),
}))

vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../PaymentCardService.js', () => cardMocks)
vi.mock('../ReferralService.js', () => ({ referralService: referralMocks }))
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

const attribution = {
  inviteCode: '23456789',
  inviteTouchId: 'ie_click',
  ip: '10.0.0.1',
  userAgent: 'vitest',
}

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
  referralMocks.onUserCreatedTx.mockResolvedValue(undefined)
})

describe('短信登录归因边界', () => {
  it('新用户建号时把邀请码与 touch 传入归因钩子', async () => {
    dataMocks.queryOne.mockResolvedValue(null)

    const result = await userService.smsLogin('13800001111', '123456', '新团队', attribution)

    expect(result.isNewUser).toBe(true)
    const input = cardMocks.createUserWithTeamCard.mock.calls[0][0]
    expect(input.onCreated).toBeTypeOf('function')

    const conn = { id: 'fake-conn' }
    await input.onCreated(conn)
    expect(referralMocks.onUserCreatedTx).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        inviteCode: '23456789',
        inviteTouchId: 'ie_click',
        ip: '10.0.0.1',
        userAgent: 'vitest',
      })
    )
  })

  it('老账号登录即使携带邀请码也不会触发归因', async () => {
    dataMocks.queryOne
      .mockResolvedValueOnce(existingUser)
      .mockResolvedValueOnce({ ...existingUser })
    cardMocks.createUserWithTeamCard.mockResolvedValue('老团队')

    const result = await userService.smsLogin('13800001111', '123456', undefined, attribution)

    expect(result.isNewUser).toBe(false)
    expect(cardMocks.createUserWithTeamCard).not.toHaveBeenCalled()
    expect(referralMocks.onUserCreatedTx).not.toHaveBeenCalled()
  })
})