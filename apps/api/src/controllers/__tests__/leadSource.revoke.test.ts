import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 撤回/删除入口的编排：必须"先 growth、后 promo"，growth 非 404 失败则本地不动。
 */

vi.mock('../../data/leadSource.js', () => ({
  PII_REVEAL_LIMITS: { perActorHour: 20, perActorDay: 100, globalDay: 200 },
  countActorReveals: vi.fn(),
  countGlobalReveals: vi.fn(),
  findLeadForRevoke: vi.fn(),
  listLeadSources: vi.fn(),
  revealLeadPhone: vi.fn(),
  revokeLeadSource: vi.fn(),
  writePiiAccessLog: vi.fn(),
}))

vi.mock('../../services/growthLeadClient.js', () => ({
  revokeLeadInGrowth: vi.fn(),
}))

import { findLeadForRevoke, revokeLeadSource } from '../../data/leadSource.js'
import { revokeLeadInGrowth } from '../../services/growthLeadClient.js'
import { revokeLeadHandler } from '../leadSource.controller.js'

const makeReq = (body: Record<string, unknown> = {}): Request =>
  ({
    params: { leadId: 'lead_1' },
    body,
    user: { id: 'admin_1', role: 'admin', phone: '13800000000', nickname: '小管' },
    ip: '203.0.113.9',
    headers: { 'user-agent': 'Mozilla/5.0' },
  }) as unknown as Request

const makeRes = (): Response =>
  ({
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  }) as unknown as Response

const reason = { reason: '用户要求删除' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(findLeadForRevoke).mockResolvedValue({
    leadId: 'lead_1',
    phoneHash: 'h'.repeat(64),
    alreadyRevoked: false,
  })
  vi.mocked(revokeLeadInGrowth).mockResolvedValue({
    leadId: 'lead_1',
    revoked: true,
    alreadyRevoked: false,
    piiCleared: true,
    clearedFields: ['phone_hash'],
    auditId: 'rev_1',
    revokedAt: '2026-12-17T10:00:00',
  })
  vi.mocked(revokeLeadSource).mockResolvedValue({
    leadId: 'lead_1',
    revoked: true,
    alreadyRevoked: false,
    clearedFields: ['phoneHash'],
  })
})

describe('POST /admin/leads/:leadId/revoke', () => {
  it('先调 growth 清理，成功后再清 promo 并写审计', async () => {
    const res = makeRes()
    await revokeLeadHandler(makeReq(reason), res)

    expect(vi.mocked(revokeLeadInGrowth).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(revokeLeadSource).mock.invocationCallOrder[0]
    )
    expect(revokeLeadInGrowth).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead_1', phoneHash: 'h'.repeat(64), operator: '小管' })
    )
    expect(revokeLeadSource).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead_1', actorId: 'admin_1', actorRole: 'admin' })
    )
    const payload = vi.mocked(res.json).mock.calls[0][0] as { code: number; data: { revoked: boolean } }
    expect(payload.code).toBe(0)
    expect(payload.data.revoked).toBe(true)
  })

  it('growth 5xx 时中止，promo 侧不做任何修改', async () => {
    vi.mocked(revokeLeadInGrowth).mockRejectedValue(
      Object.assign(new Error('boom'), { statusCode: 503, code: 6504 })
    )

    await expect(revokeLeadHandler(makeReq(reason), makeRes())).rejects.toMatchObject({
      statusCode: 502,
      code: 6504,
    })
    expect(revokeLeadSource).not.toHaveBeenCalled()
  })

  it('growth 明确 404（没有这条线索）时继续本地撤回', async () => {
    vi.mocked(revokeLeadInGrowth).mockRejectedValue(
      Object.assign(new Error('线索不存在'), { statusCode: 404, code: 6404 })
    )

    await revokeLeadHandler(makeReq(reason), makeRes())
    expect(revokeLeadSource).toHaveBeenCalledTimes(1)
  })

  it('线索不存在时 404，且不调用 growth', async () => {
    vi.mocked(findLeadForRevoke).mockResolvedValue(null)

    await expect(revokeLeadHandler(makeReq(reason), makeRes())).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(revokeLeadInGrowth).not.toHaveBeenCalled()
  })

  it('「其他」必须填写补充说明', async () => {
    await expect(
      revokeLeadHandler(makeReq({ reason: 'other' }), makeRes())
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(revokeLeadInGrowth).not.toHaveBeenCalled()
  })
})
