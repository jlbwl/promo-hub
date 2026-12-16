import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import jwt from 'jsonwebtoken'

// 路由层使用真实 requireManager：只替换账号查询与聚合数据源，鉴权链路不被绕过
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

vi.mock('../../data/leadRoi.js', () => ({
  addDays: (dateKey: string, days: number): string => {
    const [year, month, day] = dateKey.split('-').map(Number)
    return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
  },
  aggregateLeadsByChannel: vi.fn(),
  aggregateLeadsByCampaign: vi.fn(),
  aggregateLeadsDaily: vi.fn(),
  listRecentLeads: vi.fn(),
}))

vi.mock('../../utils/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    logError: vi.fn(),
  },
}))

import { readAdminById, readManager, readUser } from '../../data/index.js'
import {
  aggregateLeadsByCampaign,
  aggregateLeadsByChannel,
  aggregateLeadsDaily,
  listRecentLeads,
} from '../../data/leadRoi.js'
import leadRoiRoutes from '../leadRoi.routes.js'

const JWT_SECRET = process.env.JWT_SECRET as string

function accessToken(id: string, role: 'admin' | 'manager' | 'user'): string {
  return jwt.sign({ id, phone: '13800000000', role, type: 'access' }, JWT_SECRET, {
    expiresIn: '1h',
  })
}

let server: http.Server
let port = 0

interface RoiHttpBody {
  code?: number
  message?: string
  /** 401/403 响应里为 null，测试只读取 200 分支 */
  data: {
    totals: { leads: number; firstTouchLeads: number; registered: number }
    byChannel: Array<{ channel: string }>
    list: Array<{ leadId: string; phoneTail: string }>
  }
}

function request(
  path: string,
  token?: string
): Promise<{ status: number; body: RoiHttpBody }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'GET',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      },
      (res) => {
        let raw = ''
        res.on('data', (chunk) => {
          raw += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: raw ? JSON.parse(raw) : {} })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/api', leadRoiRoutes)
  server = app.listen(0)
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readUser).mockResolvedValue({
    id: 'user_1',
    status: 'active',
    phone: '13800000000',
  } as never)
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
  vi.mocked(aggregateLeadsByChannel).mockResolvedValue([])
  vi.mocked(aggregateLeadsByCampaign).mockResolvedValue([])
  vi.mocked(aggregateLeadsDaily).mockResolvedValue([])
  vi.mocked(listRecentLeads).mockResolvedValue({ list: [], total: 0 })
})

describe('GET /api/admin/lead-roi 权限', () => {
  it('未登录返回 401', async () => {
    const summary = await request('/api/admin/lead-roi/summary')
    const leads = await request('/api/admin/lead-roi/leads')

    expect(summary.status).toBe(401)
    expect(leads.status).toBe(401)
    expect(aggregateLeadsByChannel).not.toHaveBeenCalled()
  })

  it('普通用户返回 403', async () => {
    const token = accessToken('user_1', 'user')
    const summary = await request('/api/admin/lead-roi/summary', token)
    const leads = await request('/api/admin/lead-roi/leads', token)

    expect(summary.status).toBe(403)
    expect(leads.status).toBe(403)
    expect(aggregateLeadsByChannel).not.toHaveBeenCalled()
  })

  it('manager 返回 200 且能拿到聚合数据', async () => {
    vi.mocked(aggregateLeadsByChannel).mockResolvedValue([
      { channel: 'douyin', campaignId: '', leads: 2, firstTouchLeads: 1, registered: 1, revoked: 0 },
    ])
    const token = accessToken('manager_1', 'manager')

    const res = await request('/api/admin/lead-roi/summary?from=2026-12-01&to=2026-12-02', token)

    expect(res.status).toBe(200)
    expect(res.body.code).toBe(0)
    expect(res.body.data.totals).toMatchObject({ leads: 2, firstTouchLeads: 1, registered: 1 })
    expect(res.body.data.byChannel[0].channel).toBe('douyin')
  })

  it('admin 返回 200', async () => {
    const token = accessToken('admin_1', 'admin')

    const res = await request('/api/admin/lead-roi/leads?from=2026-12-01&to=2026-12-02', token)

    expect(res.status).toBe(200)
    expect(res.body.code).toBe(0)
  })

  it('响应体不含敏感字段', async () => {
    vi.mocked(listRecentLeads).mockResolvedValue({
      list: [
        {
          leadId: 'lead-abcdefghijklmnop',
          phoneTail: '5678',
          channel: 'douyin',
          campaignId: '',
          status: 'verified',
          firstTouch: true,
          registered: false,
          createdAt: '2026-12-01 09:00:00',
        },
      ],
      total: 1,
    })
    const token = accessToken('manager_1', 'manager')

    const res = await request('/api/admin/lead-roi/leads?from=2026-12-01&to=2026-12-02', token)

    expect(res.status).toBe(200)
    const serialized = JSON.stringify(res.body)
    for (const forbidden of ['phoneHash', 'phoneEnc', 'consentIp', 'consentUserAgent']) {
      expect(serialized).not.toContain(forbidden)
    }
    expect(res.body.data.list[0].leadId).toBe('lead****mnop')
    expect(res.body.data.list[0].phoneTail).toBe('5678')
  })
})
