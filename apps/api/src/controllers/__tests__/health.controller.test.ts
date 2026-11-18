import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Request, Response } from 'express'

const dbMock = vi.hoisted(() => ({ query: vi.fn() }))
const cacheMock = vi.hoisted(() => ({ healthCheck: vi.fn() }))

vi.mock('../../db.js', () => ({ default: dbMock }))
vi.mock('../../services/index.js', () => ({ getCacheService: () => cacheMock }))
vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { liveCheckHandler, readyCheckHandler } from '../health.controller.js'

function makeRes() {
  const res = {} as Response & { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> }
  res.status = vi.fn(() => res)
  res.json = vi.fn(() => res)
  return res
}

const req = {} as Request

beforeEach(() => {
  vi.clearAllMocks()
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

  it('ready：DB 与 Redis 都正常 -> 200 / ready=true / degraded=false', async () => {
    dbMock.query.mockResolvedValue([{ 1: 1 }])
    cacheMock.healthCheck.mockResolvedValue(true)
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.code).toBe(0)
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(false)
    expect(body.data.checks.db.ok).toBe(true)
    expect(body.data.checks.redis.ok).toBe(true)
  })

  it('ready：DB 失败 -> 503 / ready=false（硬失败）', async () => {
    dbMock.query.mockRejectedValue(new Error('connect ECONNREFUSED'))
    cacheMock.healthCheck.mockResolvedValue(true)
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(503)
    const body = res.json.mock.calls[0][0]
    expect(body.code).toBe(503)
    expect(body.data.ready).toBe(false)
    expect(body.data.checks.db.ok).toBe(false)
  })

  it('ready：Redis 不可用 -> 200 / ready=true / degraded=true（软失败）', async () => {
    dbMock.query.mockResolvedValue([{ 1: 1 }])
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
    dbMock.query.mockResolvedValue([{ 1: 1 }])
    cacheMock.healthCheck.mockRejectedValue(new Error('redis closed'))
    const res = makeRes()

    await readyCheckHandler(req, res)

    expect(res.status).toHaveBeenCalledWith(200)
    const body = res.json.mock.calls[0][0]
    expect(body.data.ready).toBe(true)
    expect(body.data.degraded).toBe(true)
  })
})
