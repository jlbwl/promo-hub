import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'

/**
 * 统计接口：角色覆盖查询身份（防越权读他人聚合）、
 * 数据库异常时的降级与生产环境禁止「全 0 伪装成功」。
 */

const dbMocks = vi.hoisted(() => ({ queryOne: vi.fn() }))
const dataMocks = vi.hoisted(() => ({
  getOrderStats: vi.fn(),
  getUserOrderStats: vi.fn(),
}))
const memoryMocks = vi.hoisted(() => ({
  getOrderStats: vi.fn(),
  readOrders: vi.fn(),
}))
const envMocks = vi.hoisted(() => ({ allowMemoryFallback: vi.fn(() => true) }))
const loggerMocks = vi.hoisted(() => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), logError: vi.fn() },
}))

vi.mock('../../db.js', () => dbMocks)
vi.mock('../../data/index.js', () => dataMocks)
vi.mock('../../data-memory.js', () => memoryMocks)
vi.mock('../../config/env.js', () => envMocks)
vi.mock('../../utils/logger.js', () => loggerMocks)

import { getDashboardStats, getStats } from '../stats.controller.js'

const makeReq = (query: Record<string, unknown> = {}, user?: { id: string; role: string }): Request =>
  ({ query, user, ip: '127.0.0.1' }) as unknown as Request

const makeRes = () => {
  const json = vi.fn()
  const status = vi.fn()
  const res = {
    json,
    status: (code: number) => {
      status(code)
      return res
    },
  } as unknown as Response
  return { res, json, status }
}

const body = (json: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  json.mock.calls[0][0] as Record<string, unknown>

const orderStats = {
  total: 3,
  pending: 1,
  approved: 1,
  pendingPayment: 0,
  settled: 1,
  settledAmount: 99.5,
  rejected: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  envMocks.allowMemoryFallback.mockReturnValue(true)
  dataMocks.getOrderStats.mockResolvedValue(orderStats)
  dataMocks.getUserOrderStats.mockResolvedValue({ ...orderStats, total: 1 })
  dbMocks.queryOne.mockResolvedValue({ total: 2, published: 1, pending: '10.5', settled: '99.5' })
})

describe('订单统计的身份覆盖', () => {
  it('用户角色强制用自己的 id，忽略客户端传的 userId', async () => {
    const { res } = makeRes()
    await getStats(makeReq({ userId: 'other' }, { id: 'u1', role: 'user' }), res)
    expect(dataMocks.getUserOrderStats).toHaveBeenCalledWith('u1')
    expect(dataMocks.getOrderStats).toHaveBeenCalledWith(undefined)
  })

  it('经理角色强制用自己的 id，并清空 userId 避免读到他人聚合', async () => {
    const { res } = makeRes()
    await getStats(makeReq({ userId: 'u9', managerId: 'm9' }, { id: 'm1', role: 'manager' }), res)
    expect(dataMocks.getOrderStats).toHaveBeenCalledWith('m1')
    expect(dataMocks.getUserOrderStats).not.toHaveBeenCalled()
  })

  it('管理员按客户端筛选，可同时给经理与用户维度的入参', async () => {
    const { res, json } = makeRes()
    await getStats(makeReq({ userId: 'u1', managerId: 'm1' }, { id: 'a1', role: 'admin' }), res)
    expect(dataMocks.getOrderStats).toHaveBeenCalledWith('m1')
    expect(dataMocks.getUserOrderStats).toHaveBeenCalledWith('u1')
    expect(body(json).data).toMatchObject({ total: 1 })
  })
})

describe('订单统计的降级', () => {
  it('全局统计查询失败且允许降级时读内存实现', async () => {
    dataMocks.getOrderStats.mockRejectedValue(new Error('db down'))
    memoryMocks.getOrderStats.mockResolvedValue(orderStats)
    const { res, json } = makeRes()

    await getStats(makeReq(), res)

    expect(memoryMocks.getOrderStats).toHaveBeenCalledWith(undefined)
    expect(body(json).data).toMatchObject({ total: 3 })
    expect(loggerMocks.default.warn).toHaveBeenCalled()
  })

  it('用户维度聚合失败时按内存订单过滤并重算金额', async () => {
    dataMocks.getUserOrderStats.mockRejectedValue(new Error('db down'))
    memoryMocks.readOrders.mockResolvedValue([
      { userId: 'u1', status: 'settled', productPrice: '50' },
      { userId: 'u1', status: 'settled', productPrice: '49.5' },
      { userId: 'u1', status: 'pending', productPrice: '0' },
      { userId: 'u2', status: 'approved', productPrice: '10' },
    ])
    const { res, json } = makeRes()

    await getStats(makeReq({}, { id: 'u1', role: 'user' }), res)

    expect(body(json).data).toMatchObject({
      total: 3,
      settled: 2,
      settledAmount: 99.5,
      pending: 1,
    })
  })

  it('禁止降级时数据库异常直接按 500 返回，不用全 0 伪装成功', async () => {
    envMocks.allowMemoryFallback.mockReturnValue(false)
    dataMocks.getOrderStats.mockRejectedValue(new Error('db down'))
    const { res, status, json } = makeRes()

    await getStats(makeReq(), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(body(json).message).toBe('获取统计失败')
    expect(memoryMocks.getOrderStats).not.toHaveBeenCalled()
  })

  it('允许降级但最终仍失败时返回全 0 统计（仅非生产路径）', async () => {
    dataMocks.getOrderStats.mockRejectedValue(new Error('db down'))
    memoryMocks.getOrderStats.mockRejectedValue(new Error('still down'))
    const { res, json } = makeRes()

    await getStats(makeReq(), res)

    expect(body(json).data).toMatchObject({ total: 0, settledAmount: 0 })
    expect(loggerMocks.default.error).toHaveBeenCalled()
  })
})

describe('仪表盘统计', () => {
  it('经理角色强制按本人 id 查询，SQL 带 managerId 参数', async () => {
    const { res, json } = makeRes()
    await getDashboardStats(makeReq({ managerId: 'm9' }, { id: 'm1', role: 'manager' }), res)

    for (const call of dbMocks.queryOne.mock.calls) {
      expect(String(call[0])).toContain('managerId = ?')
      expect(call[1]).toContain('m1')
    }
    expect(body(json).data).toEqual({
      totalProducts: 2,
      publishedProducts: 1,
      pendingCommissions: 10.5,
      totalCommissions: 99.5,
    })
  })

  it('管理员不传 managerId 时走全局聚合，空值按 0 处理', async () => {
    dbMocks.queryOne.mockResolvedValue(null)
    const { res, json } = makeRes()
    await getDashboardStats(makeReq({}, { id: 'a1', role: 'admin' }), res)

    for (const call of dbMocks.queryOne.mock.calls) {
      expect(String(call[0])).not.toContain('managerId = ?')
    }
    // 全局口径下：商品统计仍需 published 作为 SUM 参数，其余两条无参数
    expect(dbMocks.queryOne.mock.calls[0][1]).toEqual(['published'])
    expect(dbMocks.queryOne.mock.calls[1][1]).toEqual([])
    expect(dbMocks.queryOne.mock.calls[2][1]).toEqual([])
    expect(body(json).data).toMatchObject({ totalProducts: 0, pendingCommissions: 0 })
  })

  it('查询异常时按 500 返回带原始信息（非生产环境便于定位）', async () => {
    dbMocks.queryOne.mockRejectedValue(new Error('ER_NO_SUCH_TABLE'))
    const { res, status } = makeRes()
    await getDashboardStats(makeReq({}, { id: 'a1', role: 'admin' }), res)

    expect(status).toHaveBeenCalledWith(500)
    expect(loggerMocks.default.error).toHaveBeenCalled()
  })
})
