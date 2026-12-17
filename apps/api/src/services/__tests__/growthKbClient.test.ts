import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import {
  buildCanonicalString,
  canonicalQuery,
  signCanonical,
} from '../../internal/auth/hmac.js'
import {
  fetchKbEntries,
  publishKb,
  updateKbEntry,
} from '../growthKbClient.js'

/**
 * promo → growth 知识库客户端：签名串必须与 growth 侧逐字节一致，
 * 否则线上会全部 401；这里用同一套 hmac 工具反算签名做闭环验证。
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

describe('growthKbClient', () => {
  it('GET 请求带正确 HMAC 头，并返回 data', async () => {
    const mock = stubFetch({
      status: 200,
      body: { code: 0, data: { entries: [], published: null, dirty: false } },
    })

    const result = await fetchKbEntries()
    expect(result.entries).toEqual([])

    const [url, init] = mock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body?: string }
    ]
    expect(url).toBe(`${BASE}/internal/v1/kb/entries`)
    const headers = init.headers
    expect(headers['X-Jlb-Key-Id']).toBe('promo-2026a')
    expect(verifySignature(url, 'GET', headers, '')).toBe(true)
  })

  it('PUT 带 JSON body，body 参与签名', async () => {
    const mock = stubFetch({
      status: 200,
      body: { code: 0, data: { id: 'kb-submit-01', title: 't' } },
    })

    await updateKbEntry('kb-submit-01', { body: '收单前可随时撤回' }, 'admin-42')

    const [url, init] = mock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body?: string }
    ]
    expect(url).toBe(`${BASE}/internal/v1/kb/entries/kb-submit-01`)
    const headers = init.headers
    const body = String(init.body)
    expect(JSON.parse(body)).toMatchObject({ body: '收单前可随时撤回', operator: 'admin-42' })
    expect(verifySignature(url, 'PUT', headers, body)).toBe(true)
  })

  it('发布带 note 与操作人', async () => {
    const mock = stubFetch({
      status: 200,
      body: { code: 0, data: { version: 'kb-2026-12-17.2', entryCount: 27 } },
    })

    await publishKb('admin-42', '补充口径')

    const [url, init] = mock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body?: string }
    ]
    expect(url).toBe(`${BASE}/internal/v1/kb/publish`)
    expect(JSON.parse(String(init.body))).toEqual({ operator: 'admin-42', note: '补充口径' })
  })

  it('growth 400 原样透出校验信息', async () => {
    stubFetch({
      status: 400,
      body: { code: 6006, message: '知识库校验未通过', data: { errors: ['不得出现佣金'] } },
    })

    await expect(updateKbEntry('kb-settle-01', { body: '佣金 8 元' }, 'admin')).rejects.toMatchObject({
      code: 6006,
      statusCode: 400,
      message: '知识库校验未通过',
    })
  })

  it('未配置密钥时功能未开启（6005）', async () => {
    env.growth.keys = {}
    env.growth.keyId = ''
    await expect(fetchKbEntries()).rejects.toMatchObject({ code: 6005 })
  })
})
