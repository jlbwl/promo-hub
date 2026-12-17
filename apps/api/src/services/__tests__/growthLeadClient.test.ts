import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import {
  buildCanonicalString,
  canonicalQuery,
  signCanonical,
} from '../../internal/auth/hmac.js'
import { revokeLeadInGrowth } from '../growthLeadClient.js'

/**
 * 撤回线索的内部调用：签名串、body 与 404 语义必须与 growth 侧逐字节一致，
 * 否则线上会 401 或把"growth 没有这条线索"误判成失败。
 */

const BASE = 'http://127.0.0.1:3100'
const SECRET = 'promo-secret'
const originalGrowth = { ...env.growth }

function stubFetch(response: { status: number; body: unknown }): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => ({
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => response.body,
  }))
  vi.stubGlobal('fetch', mock)
  return mock
}

function verifySignature(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string
): boolean {
  const withoutBase = url.slice(BASE.length)
  const [path, query = ''] = withoutBase.split('?')
  const canonical = buildCanonicalString({
    method,
    path,
    query: canonicalQuery(query),
    timestamp: headers['X-Jlb-Timestamp'],
    nonce: headers['X-Jlb-Nonce'],
    body,
  })
  return headers['X-Jlb-Signature'] === signCanonical(SECRET, canonical)
}

beforeEach(() => {
  env.growth.baseUrl = BASE
  env.growth.keys = { 'promo-2026a': SECRET }
  env.growth.keyId = 'promo-2026a'
  env.growth.timeoutMs = 3000
})

afterEach(() => {
  Object.assign(env.growth, originalGrowth)
  vi.unstubAllGlobals()
})

describe('revokeLeadInGrowth', () => {
  it('POST 到 growth 撤回端点，body 参与签名且带来源/操作人/原因', async () => {
    const mock = stubFetch({
      status: 200,
      body: {
        code: 0,
        data: {
          leadId: 'lead_1',
          revoked: true,
          alreadyRevoked: false,
          piiCleared: true,
          clearedFields: ['phone_hash'],
          auditId: 'rev_1',
          revokedAt: '2026-12-17T10:00:00',
        },
      },
    })

    const result = await revokeLeadInGrowth({
      leadId: 'lead_1',
      phoneHash: 'h'.repeat(64),
      operator: 'admin-42',
      reason: '用户要求删除',
    })

    expect(result.alreadyRevoked).toBe(false)
    const [url, init] = mock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body?: string },
    ]
    expect(url).toBe(`${BASE}/internal/v1/leads/revoke`)
    const body = String(init.body)
    expect(JSON.parse(body)).toMatchObject({
      leadId: 'lead_1',
      source: 'promo_admin',
      operator: 'admin-42',
      reason: '用户要求删除',
    })
    expect(verifySignature(url, 'POST', init.headers, body)).toBe(true)
  })

  it('无 phoneHash 时不下发该字段（不把 null 当匹配键）', async () => {
    const mock = stubFetch({
      status: 200,
      body: { code: 0, data: { leadId: 'lead_2', alreadyRevoked: true } },
    })

    await revokeLeadInGrowth({ leadId: 'lead_2', operator: 'admin', reason: '误留资' })

    const body = JSON.parse(String((mock.mock.calls[0] as unknown as [{ body?: string }])[1].body))
    expect('phoneHash' in body).toBe(false)
  })

  it('growth 404 原样透出，供调用方决定是否继续本地撤回', async () => {
    stubFetch({ status: 404, body: { code: 6404, message: '线索不存在', data: null } })

    await expect(
      revokeLeadInGrowth({ leadId: 'missing', operator: 'admin', reason: '误留资' })
    ).rejects.toMatchObject({ code: 6404, statusCode: 404 })
  })

  it('growth 503 收敛为可重试的 503', async () => {
    stubFetch({ status: 500, body: { code: 6500, message: '服务器内部错误', data: null } })

    await expect(
      revokeLeadInGrowth({ leadId: 'lead_1', operator: 'admin', reason: '误留资' })
    ).rejects.toMatchObject({ code: 6504, statusCode: 503 })
  })
})
