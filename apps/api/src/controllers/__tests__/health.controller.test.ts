import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

const dbMock = vi.hoisted(() => ({ query: vi.fn() }))
const cacheMock = vi.hoisted(() => ({ healthCheck: vi.fn() }))
const tzMock = vi.hoisted(() => ({ buildTimezoneDiagnostics: vi.fn() }))

vi.mock('../../db.js', () => ({ default: dbMock }))
vi.mock('../../utils/timezone.js', () => ({
  TIMEZONE_DIAGNOSTIC_SQL: 'SELECT_TIMEZONE_DIAGNOSTICS',
  buildTimezoneDiagnostics: tzMock.buildTimezoneDiagnostics,
}))
vi.mock('../../services/index.js', () => ({ getCacheService: () => cacheMock }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { liveCheckHandler, readyCheckHandler } from '../health.controller.js'

function makeTz(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    sessionTimeZone: '+08:00',
    globalTimeZone: 'SYSTEM',
    systemTimeZone: 'CST',
    dbNow: '2026-11-27 21:00:00',
    dbUtcNow: '2026-11-27 13:00:00',
    dbOffsetSeconds: 28800,
    serverLocalTime: '2026-11-27 21:00:00',
    serverTimeZone: 'Asia/Shanghai',
    serverOffsetSeconds: 28800,
    serverAligned: true,
    dbNowVsServerSeconds: 0,
    clockAligned: true,
    ...overrides,
  }
}

function makeRes() {
  const res = {} as Response & { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> }
  res.status = vi.fn(() => res)
  res.json = vi.fn(() => res)
  return res
}

const req = {} as Request

beforeEach(() => {
  vi.clearAllMocks()
  tzMock.buildTimezoneDiagnostics.mockReturnValue(makeTz())
  dbMock.query.mockResolvedValue([[{ sessionTimeZone: '+08:00' }]])
  cacheMock.healthCheck.mockResolvedValue(true)
})

describe('health.controller', () => {
  it('live 恒 200，只返回 uptime', () => {
    const res = makeRes()
    liveCheckHandler(req, res)

    expect(res.status).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith({
      code: 0,
      message: 'ok',
      data: { uptime: expect.any(Number) }
    })
  })

  it('ready：DB 与 Redis 都正常 -> 200 / ready=true / degraded=false，并输出时区诊断', async () => {
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.code).toBe(0)
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(false)
    expect(body.data.checks.db.ok).toBe(true)
    expect(body.data.checks.redis.ok).toBe(true)
    expect(body.data.checks.timezone.ok).toBe(true)
    expect(body.data.checks.timezone.sessionTimeZone).toBe('+08:00')
  })

  it('ready：DB 失败 -> 503 / ready=false（硬失败）', async () => {
    dbMock.query.mockRejectedValue(new Error('connect ECONNREFUSED'))
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0][0]
    expect(body.code).toBe(503)
    expect(body.data.ready).toBe(false)
    expect(body.data.checks.db.ok).toBe(false)
    expect(body.message).toBe('database unavailable')
  })

  it('ready：会话时区未固定为 +08:00 -> 503（硬失败）', async () => {
    tzMock.buildTimezoneDiagnostics.mockReturnValue(makeTz({ ok: false, sessionTimeZone: 'SYSTEM' }))
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0][0]
    expect(body.data.ready).toBe(false)
    expect(body.message).toContain('database timezone mismatch')
  })

  it('ready：服务器进程时区非 +08 -> 200 / degraded=true（软失败）', async () => {
    tzMock.buildTimezoneDiagnostics.mockReturnValue(
      makeTz({
        serverLocalTime: '2026-11-27 13:00:00',
        serverTimeZone: 'UTC',
        serverOffsetSeconds: 0,
        serverAligned: false,
        dbNowVsServerSeconds: -28800,
      })
    )
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(true)
    expect(body.message).toContain('server timezone not aligned')
  })

  it('ready：Redis 不可用 -> 200 / ready=true / degraded=true（软失败）', async () => {
    cacheMock.healthCheck.mockResolvedValue(false)
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(true)
    expect(body.data.checks.redis.ok).toBe(false)
  })

  it('ready：Redis 探测抛错也按软失败处理', async () => {
    cacheMock.healthCheck.mockRejectedValue(new Error('redis closed'))
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(true)
  })
})
