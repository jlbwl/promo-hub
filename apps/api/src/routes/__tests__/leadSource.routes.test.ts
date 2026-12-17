import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import jwt from 'jsonwebtoken'

// 路由层使用真实 requireManager / requireAdmin：只替换账号查询与数据源，鉴权链路不被绕过
vi.mock('../../data/index.js', () => ({
  readUser: vi.fn(),
  readManager: vi.fn(),
  readAdminById: vi.fn(),
}))

vi.mock('../../services/cache/index.js', () => ({
  getCacheService: () => ({
    isRedisAvailable: () => false,
    get: async () => null,
    set: async () => undefined,
    delete: async () => undefined,
  }),
}))

vi.mock('../../data/leadSource.js', () => ({
  PII_REVEAL_LIMITS: { perActorHour: 20, perActorDay: 100, globalDay: 200 },
  listLeadSources: vi.fn(),
  revealLeadPhone: vi.fn(),
  writePiiAccessLog: vi.fn(),
  countActorReveals: vi.fn(),
  countGlobalReveals: vi.fn(),
}))

// 跟进接口只做转发：把 growth 调用整体替换，验证权限与入参透传
vi.mock('../../services/growthLeadClient.js', () => ({
  revokeLeadInGrowth: vi.fn(),
  listLeadFollowLogs: vi.fn(),
  addLeadFollow: vi.fn(),
  updateLeadFollowStatus: vi.fn(),
}))

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
    logRejection: vi.fn(),
  },
}))

import { readAdminById, readManager, readUser } from '../../data/index.js'
import {
  countActorReveals,
  countGlobalReveals,
  listLeadSources,
  revealLeadPhone,
  writePiiAccessLog,
} from '../../data/leadSource.js'
import {
  addLeadFollow,
  listLeadFollowLogs,
  updateLeadFollowStatus,
} from '../../services/growthLeadClient.js'
import leadSourceRoutes from '../leadSource.routes.js'
import { errorHandler } from '../../utils/response.js'

const JWT_SECRET = process.env.JWT_SECRET as string

function accessToken(id: string, role: 'admin' | 'manager' | 'user'): string {
  return jwt.sign({ id, phone: '13800000000', role, type: 'access' }, JWT_SECRET, {
    expiresIn: '1h',
  })
}

let server: http.Server
let port = 0

interface HttpBody {
  code?: number
  message?: string
  data: {
    list: Array<{ leadId: string; phoneMasked: string; canReveal: boolean }>
    total: number
    phone?: string
    maskedPhone?: string
    visibleSeconds?: number
    followStatus?: number
    lastFollowTime?: string
    logs?: Array<{ id: string; content: string }>
  } | null
}

function request(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; body: HttpBody }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      },
      (res) => {
        let raw = ''
        res.on('data', (chunk) => {
          raw += chunk
        })
        res.on('end', () => {
          // 非 JSON（如 Express 默认错误页）不抛异常，直接把原始响应交给断言
          let parsed: HttpBody = {} as HttpBody
          try {
            parsed = raw ? (JSON.parse(raw) as HttpBody) : ({} as HttpBody)
          } catch {
            parsed = { message: raw } as HttpBody
          }
          resolve({ status: res.statusCode || 0, body: parsed })
        })
      }
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api', leadSourceRoutes)
  // 与生产一致：业务错误统一走 errorHandler 输出 JSON（否则 Express 默认 HTML 错误页）
  app.use(errorHandler)
  server = app.listen(0)
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const ADMIN_TOKEN = (): string => accessToken('admin_1', 'admin')
const MANAGER_TOKEN = (): string => accessToken('manager_1', 'manager')
const USER_TOKEN = (): string => accessToken('user_1', 'user')
const REASON = { reason: '回访' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readUser).mockResolvedValue({ id: 'user_1', status: 'active', phone: '13800000000' } as never)
  vi.mocked(readManager).mockResolvedValue({
    id: 'manager_1',
    status: 'active',
    phone: '13800000001',
    name: '渠道经理',
    role: 'manager',
    teamName: '华东一队',
  } as never)
  vi.mocked(readAdminById).mockResolvedValue({
    id: 'admin_1',
    status: 'active',
    phone: '13800000002',
    name: '管理员',
  } as never)
  vi.mocked(listLeadSources).mockResolvedValue({ list: [], total: 0 })
  vi.mocked(revealLeadPhone).mockResolvedValue({ ok: true, phone: '13800004400' })
  vi.mocked(writePiiAccessLog).mockResolvedValue(undefined)
  vi.mocked(countActorReveals).mockResolvedValue(0)
  vi.mocked(countGlobalReveals).mockResolvedValue(0)

  const followState = {
    leadId: 'lead_1',
    followStatus: 1,
    lastFollowTime: '2026-12-17 10:00:00',
    revoked: false,
  }
  vi.mocked(listLeadFollowLogs).mockResolvedValue({
    ...followState,
    logs: [
      {
        id: 'fwl_1',
        leadId: 'lead_1',
        followType: '电话',
        content: '已电话沟通',
        nextFollowTime: '',
        createdBy: '渠道经理',
        createdAt: '2026-12-17 10:00:00',
      },
    ],
  })
  vi.mocked(addLeadFollow).mockResolvedValue({
    ...followState,
    log: {
      id: 'fwl_2',
      leadId: 'lead_1',
      followType: '微信',
      content: '已加微信',
      nextFollowTime: '',
      createdBy: '渠道经理',
      createdAt: '2026-12-17 11:00:00',
    },
  })
  vi.mocked(updateLeadFollowStatus).mockResolvedValue({ ...followState, followStatus: 3 })
})

describe('AI 获客线索明细 权限', () => {
  it('未登录时列表与解密都返回 401', async () => {
    const list = await request('GET', '/api/admin/leads')
    const reveal = await request('POST', '/api/admin/leads/lead_1/reveal-phone', undefined, REASON)

    expect(list.status).toBe(401)
    expect(reveal.status).toBe(401)
    expect(listLeadSources).not.toHaveBeenCalled()
    expect(revealLeadPhone).not.toHaveBeenCalled()
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('普通用户列表与解密都返回 403', async () => {
    const list = await request('GET', '/api/admin/leads', USER_TOKEN())
    const reveal = await request('POST', '/api/admin/leads/lead_1/reveal-phone', USER_TOKEN(), REASON)

    expect(list.status).toBe(403)
    expect(reveal.status).toBe(403)
    expect(listLeadSources).not.toHaveBeenCalled()
    expect(revealLeadPhone).not.toHaveBeenCalled()
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('manager 可看列表，但解密返回 403 且不写审计', async () => {
    const list = await request('GET', '/api/admin/leads?from=2026-12-01&to=2026-12-02', MANAGER_TOKEN())
    const reveal = await request('POST', '/api/admin/leads/lead_1/reveal-phone', MANAGER_TOKEN(), REASON)

    expect(list.status).toBe(200)
    expect(reveal.status).toBe(403)
    expect(revealLeadPhone).not.toHaveBeenCalled()
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('manager 可看列表，响应只含掩码号', async () => {
    vi.mocked(listLeadSources).mockResolvedValue({
      list: [
        {
          leadId: 'lead_1',
          phoneMasked: '138****4400',
          channel: 'douyin',
          campaignId: 'cmp_1',
          status: 'verified',
          firstTouch: true,
          registered: false,
          firstOrder: false,
          canReveal: true,
          consentAt: '2026-12-16 10:00:00',
          registeredAt: '',
          createdAt: '2026-12-16 10:00:00',
        },
      ],
      total: 1,
    })

    const res = await request('GET', '/api/admin/leads?from=2026-12-01&to=2026-12-02', MANAGER_TOKEN())

    expect(res.status).toBe(200)
    expect(res.body.data?.total).toBe(1)
    expect(res.body.data?.list[0].phoneMasked).toBe('138****4400')

    const serialized = JSON.stringify(res.body)
    for (const forbidden of ['phoneHash', 'phoneEnc', '13800004400', 'consentIp']) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('admin 也可访问列表', async () => {
    const res = await request('GET', '/api/admin/leads?from=2026-12-01&to=2026-12-02', ADMIN_TOKEN())

    expect(res.status).toBe(200)
  })
})

describe('查看完整号码（仅 admin）', () => {
  it('解密成功返回明文，并写入带理由的审计（操作人 / 线索 / 理由 / IP）', async () => {
    const res = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), {
      reason: '客诉',
      reasonNote: '客户投诉需核对号码',
    })

    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      leadId: 'lead_1',
      phone: '13800004400',
      maskedPhone: '138****4400',
      visibleSeconds: 30,
    })
    expect(revealLeadPhone).toHaveBeenCalledWith('lead_1')
    expect(writePiiAccessLog).toHaveBeenCalledTimes(1)
    expect(writePiiAccessLog).toHaveBeenCalledWith(
      expect.objectContaining({
        leadId: 'lead_1',
        actorId: 'admin_1',
        actorRole: 'admin',
        action: 'reveal_phone',
        reason: '客诉',
        reasonNote: '客户投诉需核对号码',
        ip: expect.any(String),
      })
    )
  })

  it('理由缺失或不合法时 400，不触发解密与审计', async () => {
    const missing = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), {})
    const invalid = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), {
      reason: '随便看看',
    })

    expect(missing.status).toBe(400)
    expect(invalid.status).toBe(400)
    expect(revealLeadPhone).not.toHaveBeenCalled()
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('理由为 other 但没填说明时 400', async () => {
    const res = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), {
      reason: 'other',
    })

    expect(res.status).toBe(400)
    expect(String(res.body.message)).toContain('补充说明')
    expect(revealLeadPhone).not.toHaveBeenCalled()
  })

  it('每次查看都单独记一条审计', async () => {
    await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), REASON)
    await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), REASON)

    expect(writePiiAccessLog).toHaveBeenCalledTimes(2)
  })

  it('号码不可解密时返回业务提示且不写审计', async () => {
    vi.mocked(revealLeadPhone).mockResolvedValue({ ok: false, reason: 'cipher_unavailable' })

    const res = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), REASON)

    expect(res.status).toBe(400)
    expect(String(res.body.message)).toContain('无法查看完整号码')
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('线索不存在返回 404', async () => {
    vi.mocked(revealLeadPhone).mockResolvedValue({ ok: false, reason: 'not_found' })

    const res = await request('POST', '/api/admin/leads/missing/reveal-phone', ADMIN_TOKEN(), REASON)

    expect(res.status).toBe(404)
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('超过每小时上限返回 429，不写审计', async () => {
    vi.mocked(countActorReveals).mockResolvedValue(20)

    const res = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), REASON)

    expect(res.status).toBe(429)
    expect(revealLeadPhone).not.toHaveBeenCalled()
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })

  it('全站日上限达到后返回 429', async () => {
    vi.mocked(countGlobalReveals).mockResolvedValue(200)

    const res = await request('POST', '/api/admin/leads/lead_1/reveal-phone', ADMIN_TOKEN(), REASON)

    expect(res.status).toBe(429)
    expect(writePiiAccessLog).not.toHaveBeenCalled()
  })
})

describe('跟进接口权限（manager / admin，且不放开解密）', () => {
  const followBody = { followType: '电话', content: '已电话沟通' }

  it('未登录时三个跟进接口都返回 401', async () => {
    const logs = await request('GET', '/api/admin/leads/lead_1/follow-logs')
    const follow = await request('POST', '/api/admin/leads/lead_1/follow', undefined, followBody)
    const status = await request('PUT', '/api/admin/leads/lead_1/status', undefined, {
      followStatus: 3,
    })

    expect(logs.status).toBe(401)
    expect(follow.status).toBe(401)
    expect(status.status).toBe(401)
    expect(listLeadFollowLogs).not.toHaveBeenCalled()
    expect(addLeadFollow).not.toHaveBeenCalled()
    expect(updateLeadFollowStatus).not.toHaveBeenCalled()
  })

  it('普通用户三个跟进接口都返回 403', async () => {
    const logs = await request('GET', '/api/admin/leads/lead_1/follow-logs', USER_TOKEN())
    const follow = await request('POST', '/api/admin/leads/lead_1/follow', USER_TOKEN(), followBody)
    const status = await request('PUT', '/api/admin/leads/lead_1/status', USER_TOKEN(), {
      followStatus: 3,
    })

    expect(logs.status).toBe(403)
    expect(follow.status).toBe(403)
    expect(status.status).toBe(403)
    expect(addLeadFollow).not.toHaveBeenCalled()
  })

  it('manager 可读日志、提交跟进、修改状态', async () => {
    const logs = await request('GET', '/api/admin/leads/lead_1/follow-logs', MANAGER_TOKEN())
    const follow = await request(
      'POST',
      '/api/admin/leads/lead_1/follow',
      MANAGER_TOKEN(),
      followBody
    )
    const status = await request('PUT', '/api/admin/leads/lead_1/status', MANAGER_TOKEN(), {
      followStatus: 3,
    })

    expect(logs.status).toBe(200)
    expect(logs.body.data?.logs?.[0].content).toBe('已电话沟通')
    expect(follow.status).toBe(200)
    expect(follow.body.data?.followStatus).toBe(1)
    expect(status.status).toBe(200)
    expect(status.body.data?.followStatus).toBe(3)
    expect(addLeadFollow).toHaveBeenCalledWith(
      // Bearer 直连时 JWT 里没有昵称，操作人回落为账号 id（与解密审计同口径）
      expect.objectContaining({ leadId: 'lead_1', operator: 'manager_1', followType: '电话' })
    )
    // 跟进权限不放宽解密：manager 仍然只能看掩码
    const reveal = await request('POST', '/api/admin/leads/lead_1/reveal-phone', MANAGER_TOKEN(), REASON)
    expect(reveal.status).toBe(403)
    expect(revealLeadPhone).not.toHaveBeenCalled()
  })

  it('跟进响应不含手机号明文', async () => {
    const logs = await request('GET', '/api/admin/leads/lead_1/follow-logs', MANAGER_TOKEN())

    const serialized = JSON.stringify(logs.body)
    for (const forbidden of ['13800004400', 'phoneEnc', 'phoneHash']) {
      expect(serialized).not.toContain(forbidden)
    }
  })
})
