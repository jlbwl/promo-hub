import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import type { Request } from 'express'
import { checkDirectRequest, loopbackOnly } from '../auth/loopbackGuard.js'

/**
 * internal 链路的"边界行为"集成测试（不触库）：
 * - 公网 /api/internal/... 必须 404（不注册别名）
 * - 能力开关关闭 → 403 + 6005
 * - 未签名 → 401 + 6001
 * - 仅回环直连守卫的 4 条判据
 *
 * 这些用例只走到鉴权即返回，因此不需要数据库与 Redis。
 */
function invoke(
  app: express.Express,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      const req = http.request(
        { host: '127.0.0.1', port, path: opts.path, method: opts.method, headers: opts.headers },
        (res) => {
          let data = ''
          res.on('data', (c) => (data += c))
          res.on('end', () => {
            server.close()
            try {
              resolve({ status: res.statusCode ?? 0, json: data ? JSON.parse(data) : {} })
            } catch {
              resolve({ status: res.statusCode ?? 0, json: { raw: data } })
            }
          })
        }
      )
      req.on('error', (e) => {
        server.close()
        reject(e)
      })
      if (opts.body) req.write(opts.body)
      req.end()
    })
  })
}

async function buildApp(): Promise<express.Express> {
  const { default: internalRouter } = await import('../routes/index.js')
  // 复用真实应用的错误信封，保证测试断言的是生产实际响应形态
  const { errorHandler } = await import('../../utils/response.js')
  const app = express()
  // 与 index.ts 同序：守卫 → raw → 路由
  app.use('/internal', loopbackOnly)
  app.use('/internal/v1', express.raw({ type: () => true, limit: '1mb' }), internalRouter)
  app.use((_req, res) => res.status(404).json({ code: 404, message: 'Not Found', data: null }))
  app.use(errorHandler)
  return app
}

describe('仅回环直连守卫（4 条判据）', () => {
  const fakeReq = (remoteAddress: string, headers: Record<string, string> = {}) =>
    ({ socket: { remoteAddress }, headers }) as unknown as Request

  it('① 回环 + 无反代头 → 放行（无签名因此得 401，说明走到了 HMAC）', async () => {
    process.env.INTERNAL_KEYS = '{"growth-2026a":"secret-a"}'
    const app = await buildApp()
    const res = await invoke(app, { method: 'POST', path: '/internal/v1/leads', body: '{}' })
    expect(res.status).toBe(401)
    expect(res.json.code).toBe(6001)
  })

  it('② 非回环地址 → 404（不泄露路径存在）', () => {
    expect(checkDirectRequest(fakeReq('10.1.2.3'))).toEqual({ ok: false, reason: 'non-loopback' })
  })

  it('③ 回环 + x-forwarded-for → 404', async () => {
    process.env.INTERNAL_KEYS = '{"growth-2026a":"secret-a"}'
    const app = await buildApp()
    const res = await invoke(app, {
      method: 'POST',
      path: '/internal/v1/leads',
      headers: { 'x-forwarded-for': '203.0.113.9' },
      body: '{}',
    })
    expect(res.status).toBe(404)
  })

  it('④ 回环 + x-real-ip → 404', async () => {
    process.env.INTERNAL_KEYS = '{"growth-2026a":"secret-a"}'
    const app = await buildApp()
    const res = await invoke(app, {
      method: 'POST',
      path: '/internal/v1/leads',
      headers: { 'x-real-ip': '203.0.113.9' },
      body: '{}',
    })
    expect(res.status).toBe(404)
  })

  it('x-forwarded-proto / forwarded 同样算反代', () => {
    expect(checkDirectRequest(fakeReq('127.0.0.1', { 'x-forwarded-proto': 'https' }))).toEqual({
      ok: false,
      reason: 'proxy-header',
    })
    expect(checkDirectRequest(fakeReq('127.0.0.1', { forwarded: 'for=203.0.113.9' }))).toEqual({
      ok: false,
      reason: 'proxy-header',
    })
    expect(checkDirectRequest(fakeReq('::1'))).toEqual({ ok: true })
    expect(checkDirectRequest(fakeReq('::ffff:127.0.0.1'))).toEqual({ ok: true })
  })
})

describe('internal 路由边界', () => {
  const originalKeys = process.env.INTERNAL_KEYS
  const originalEnabled = process.env.INTERNAL_API_ENABLED

  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    process.env.INTERNAL_KEYS = originalKeys
    process.env.INTERNAL_API_ENABLED = originalEnabled
  })

  it('能力开关关闭（无 INTERNAL_KEYS）→ 403 + 6005', async () => {
    process.env.INTERNAL_KEYS = ''
    const app = await buildApp()
    const res = await invoke(app, { method: 'POST', path: '/internal/v1/leads', body: '{}' })
    expect(res.status).toBe(403)
    expect(res.json.code).toBe(6005)
  })

  it('未带签名头 → 401 + 6001（且不回显失败原因）', async () => {
    process.env.INTERNAL_KEYS = '{"growth-2026a":"secret-a"}'
    const app = await buildApp()
    const res = await invoke(app, { method: 'POST', path: '/internal/v1/leads', body: '{}' })
    expect(res.status).toBe(401)
    expect(res.json.code).toBe(6001)
    expect(String(res.json.message)).toBe('未授权')
  })
})
