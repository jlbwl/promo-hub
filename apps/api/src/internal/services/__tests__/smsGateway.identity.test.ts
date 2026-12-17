import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 内部短信验证码：identity_verify 场景与 lead_* 的差异。
 *
 * 重点断言：
 * - 新场景可发送/校验，Redis key 按 scene 隔离；
 * - 校验成功回传 userId（growth 侧绑定只用它），未注册时为 null；
 * - identity_verify 不改 lead_source 状态（只有 lead_* 才 markLeadsVerified）；
 * - 来源 IP 使用调用方传入的"渠道用户"维度，而不是回环地址。
 */

const h = vi.hoisted(() => {
  const store = new Map<string, unknown>()
  const cache = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value)
    }),
    delete: vi.fn(async (key: string) => {
      store.delete(key)
    }),
    incrementCounter: vi.fn(async () => ({ count: 1, resetAt: Date.now() + 60000 })),
  }
  return {
    store,
    cache,
    queryOne: vi.fn(),
    sendSmsCode: vi.fn(async () => ({ success: true, message: 'ok' })),
    markLeadsVerified: vi.fn(async () => undefined),
  }
})

vi.mock('../../../services/cache/index.js', () => ({ getCacheService: () => h.cache }))
vi.mock('../../../db.js', () => ({ queryOne: h.queryOne }))
vi.mock('../../../utils/sms.js', () => ({
  generateSmsCode: () => '123456',
  sendSmsCode: h.sendSmsCode,
}))
vi.mock('../leads.js', () => ({ markLeadsVerified: h.markLeadsVerified }))

import { hashPhone } from '../../phone/hash.js'
import { sendInternalSmsCode, verifyInternalSmsCode } from '../smsGateway.js'

const PHONE = '13800004400'

function seedCode(scene: string, code = '123456'): string {
  const key = `sms:code:int:${scene}:${hashPhone(PHONE)}`
  h.store.set(key, { code, createdAt: Date.now() })
  return key
}

beforeEach(() => {
  process.env.INTERNAL_PHONE_HASH_KEY = Buffer.alloc(32, 7).toString('base64')
  h.store.clear()
  vi.clearAllMocks()
  h.cache.incrementCounter.mockResolvedValue({ count: 1, resetAt: Date.now() + 60000 })
  h.sendSmsCode.mockResolvedValue({ success: true, message: 'ok' })
})

describe('内部短信 · identity_verify 场景', () => {
  it('允许发送，并按 scene 隔离存储与来源维度频控', async () => {
    const result = await sendInternalSmsCode({
      phone: PHONE,
      scene: 'identity_verify',
      requestId: 'req-1',
      sourceIp: 'web:visitor-0001',
    })

    expect(result).toEqual({ expiresIn: 300, resendAfterSeconds: 60 })
    const keys = h.cache.set.mock.calls.map(([key]) => key as string)
    expect(keys.some((key) => key.startsWith('sms:code:int:identity_verify:'))).toBe(true)
    expect(h.cache.incrementCounter.mock.calls.map(([key]) => key as string)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('sms:rl:int:phone:1m:'),
        expect.stringContaining('sms:rl:int:ip:1d:web:visitor-0001'),
      ])
    )
  })

  it('校验成功回传 userId，且不改 lead_source', async () => {
    const key = seedCode('identity_verify')
    h.queryOne.mockResolvedValue({ id: 'u_4400' })

    const result = await verifyInternalSmsCode({
      phone: PHONE,
      code: '123456',
      scene: 'identity_verify',
    })

    expect(result).toMatchObject({ verified: true, registered: true, userId: 'u_4400' })
    expect(h.store.has(key)).toBe(false) // 一次性
    expect(h.markLeadsVerified).not.toHaveBeenCalled()
  })

  it('未注册号码返回 registered=false / userId=null', async () => {
    seedCode('identity_verify')
    h.queryOne.mockResolvedValue(null)

    const result = await verifyInternalSmsCode({
      phone: PHONE,
      code: '123456',
      scene: 'identity_verify',
    })

    expect(result).toMatchObject({ verified: true, registered: false, userId: null })
  })

  it('验证码错误不消费、不删除', async () => {
    const key = seedCode('identity_verify')

    await expect(
      verifyInternalSmsCode({ phone: PHONE, code: '000000', scene: 'identity_verify' })
    ).rejects.toMatchObject({ code: 2005 })
    expect(h.store.has(key)).toBe(true)
    expect(h.queryOne).not.toHaveBeenCalled()
  })

  it('未发送/已过期时统一返回 2005', async () => {
    await expect(
      verifyInternalSmsCode({ phone: PHONE, code: '123456', scene: 'identity_verify' })
    ).rejects.toMatchObject({ code: 2005 })
  })

  it('未知 scene 直接拒绝', async () => {
    await expect(
      sendInternalSmsCode({ phone: PHONE, scene: 'login', requestId: 'r2', sourceIp: '' })
    ).rejects.toMatchObject({ code: 6006 })
    await expect(
      verifyInternalSmsCode({ phone: PHONE, code: '123456', scene: 'login' })
    ).rejects.toMatchObject({ code: 6006 })
  })

  it('lead_verify 仍回写线索已验证状态', async () => {
    seedCode('lead_verify')
    h.queryOne.mockResolvedValue({ id: 'u_1' })

    await verifyInternalSmsCode({ phone: PHONE, code: '123456', scene: 'lead_verify' })

    expect(h.markLeadsVerified).toHaveBeenCalledTimes(1)
  })
})
