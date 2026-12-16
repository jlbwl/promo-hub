import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `backfillLeadRegistered` 的幂等与边界。
 *
 * 关键在于"只补空"：已回写过（promoUserId 非空）或已撤回的行必须整行跳过，
 * 否则第二次登录会把 registeredAt 覆盖成登录时间、甚至把撤回的线索复活。
 */

const dbMocks = vi.hoisted(() => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

const loggerMocks = vi.hoisted(() => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('../../../db.js', () => dbMocks)
vi.mock('../../../utils/logger.js', () => loggerMocks)

import { backfillLeadRegistered, backfillLeadRegisteredSafely } from '../leads.js'

const PHONE_HASH = 'a'.repeat(64)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('backfillLeadRegistered', () => {
  it('有待回写行时按 phoneHash 更新，返回受影响的 leadId', async () => {
    dbMocks.query
      .mockResolvedValueOnce([{ leadId: 'lead_1' }, { leadId: 'lead_2' }])
      .mockResolvedValueOnce({ affectedRows: 2 })

    const result = await backfillLeadRegistered({
      phoneHash: PHONE_HASH,
      promoUserId: 'u_1',
      registeredAt: '2026-12-16 20:13:14',
    })

    expect(result).toEqual({ updated: 2, leadIds: ['lead_1', 'lead_2'] })
    const sql = String(dbMocks.query.mock.calls[1][0])
    // 只补空：已注册行与已撤回国都不参与更新
    expect(sql).toContain('promoUserId IS NULL')
    expect(sql).toContain('IFNULL(registeredAt')
    expect(sql).toContain('consentRevokedAt IS NULL')
    expect(sql).toContain("status <> 'revoked'")
    expect(sql).toContain("status = 'registered'")
    expect(dbMocks.query.mock.calls[1][1]).toEqual(['u_1', '2026-12-16 20:13:14', PHONE_HASH])
  })

  it('没有待回写行时只查一次，不执行 UPDATE（第二次登录不重复写）', async () => {
    dbMocks.query.mockResolvedValueOnce([])

    const result = await backfillLeadRegistered({
      phoneHash: PHONE_HASH,
      promoUserId: 'u_1',
      registeredAt: '2026-12-16 20:13:14',
    })

    expect(result).toEqual({ updated: 0, leadIds: [] })
    expect(dbMocks.query).toHaveBeenCalledTimes(1)
  })

  it('phoneHash 为空时静默跳过，不碰数据库', async () => {
    const result = await backfillLeadRegistered({
      phoneHash: '',
      promoUserId: 'u_1',
      registeredAt: '2026-12-16 20:13:14',
    })

    expect(result).toEqual({ updated: 0, leadIds: [] })
    expect(dbMocks.query).not.toHaveBeenCalled()
  })

  it('无匹配线索（查不到行）时静默跳过', async () => {
    dbMocks.query.mockResolvedValueOnce([])

    const result = await backfillLeadRegistered({
      phoneHash: PHONE_HASH,
      promoUserId: 'u_2',
      registeredAt: '2026-12-16 20:13:14',
    })

    expect(result.updated).toBe(0)
    expect(loggerMocks.default.warn).not.toHaveBeenCalled()
  })
})

describe('backfillLeadRegisteredSafely', () => {
  it('回写抛错时只告警，不向上抛', async () => {
    dbMocks.query.mockRejectedValue(new Error('db down'))

    await expect(
      backfillLeadRegisteredSafely({
        phoneHash: PHONE_HASH,
        promoUserId: 'u_1',
        registeredAt: '2026-12-16 20:13:14',
      })
    ).resolves.toBeUndefined()

    expect(loggerMocks.default.warn).toHaveBeenCalledTimes(1)
    const payload = loggerMocks.default.warn.mock.calls[0][1] as Record<string, unknown>
    // 日志里绝不能出现手机号或哈希明文
    expect(JSON.stringify(payload)).not.toContain(PHONE_HASH)
    expect(payload.userId).toBe('u_1')
    expect(payload.error).toBe('db down')
  })

  it('成功时记录 leadId 便于对账', async () => {
    dbMocks.query
      .mockResolvedValueOnce([{ leadId: 'lead_9' }])
      .mockResolvedValueOnce({ affectedRows: 1 })

    await backfillLeadRegisteredSafely({
      phoneHash: PHONE_HASH,
      promoUserId: 'u_9',
      registeredAt: '2026-12-16 20:13:14',
    })

    const payload = loggerMocks.default.info.mock.calls[0][1] as Record<string, unknown>
    expect(payload.leadIds).toEqual(['lead_9'])
    expect(payload.updated).toBe(1)
  })
})
