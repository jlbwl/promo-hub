import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 缓存读取的类型边界（D4）。
 *
 * `get<T>` / `getAndDelete<T>` 保留给「值结构与写入侧一致」的既有调用点；
 * 安全敏感的读取走 `getAs` / `getAndDeleteAs`，由 guard 校验结构：
 * - guard 拒绝 → 按未命中返回 null 并记 warn，不把畸形数据带进业务；
 * - 缓存里是坏 JSON（半截写入 / 人工改脏）→ 同样按未命中处理，不抛错。
 */

const h = vi.hoisted(() => {
  const client = {
    connect: vi.fn(async () => undefined),
    on: vi.fn(),
    quit: vi.fn(async () => undefined),
    ping: vi.fn(async () => 'PONG'),
    info: vi.fn(async () => '# Server\r\nredis_version:6.2.22\r\n'),
    get: vi.fn(),
    getDel: vi.fn(),
    setEx: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 1),
  }
  return { client, createClient: vi.fn(() => client) }
})

vi.mock('redis', () => ({ createClient: h.createClient }))
vi.mock('../../../utils/logger.js', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

import logger from '../../../utils/logger.js'
import { CacheService } from '../CacheService.js'

interface Ticket {
  userId: string
  expiresAt: number
}

/** 一次性票据的字段校验：结构不符返回 null */
const toTicket = (value: unknown): Ticket | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.userId !== 'string' || !record.userId) return null
  if (typeof record.expiresAt !== 'number') return null
  return { userId: record.userId, expiresAt: record.expiresAt }
}

let svc: CacheService | null = null

async function createConnected(): Promise<CacheService> {
  svc = new CacheService({ host: '127.0.0.1', port: 6379 })
  await svc.connect()
  return svc
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(async () => {
  await svc?.disconnect()
  svc = null
})

describe('getAs：按 guard 校验后才返回', () => {
  it('结构合法时返回业务对象', async () => {
    const cache = await createConnected()
    h.client.get.mockResolvedValue(JSON.stringify({ userId: 'u1', expiresAt: 1000 }))

    await expect(cache.getAs('ticket:t1', toTicket)).resolves.toEqual({
      userId: 'u1',
      expiresAt: 1000,
    })
  })

  it('结构不符时按未命中返回 null，并记录 warn', async () => {
    const cache = await createConnected()
    h.client.get.mockResolvedValue(JSON.stringify({ userId: '', expiresAt: 'soon' }))

    await expect(cache.getAs('ticket:t1', toTicket)).resolves.toBeNull()
    expect(logger.warn).toHaveBeenCalledWith(
      '[Cache] 缓存值未通过结构校验，按未命中处理',
      expect.objectContaining({ key: 'promo:ticket:t1' })
    )
  })

  it('缓存里不是合法 JSON 时按未命中处理，不抛错', async () => {
    const cache = await createConnected()
    h.client.get.mockResolvedValue('{"userId":"u1"')

    await expect(cache.getAs('ticket:t1', toTicket)).resolves.toBeNull()
    expect(logger.warn).toHaveBeenCalledWith(
      '[Cache] 缓存值不是合法 JSON，按未命中处理',
      expect.anything()
    )
  })

  it('键不存在时不调用 guard', async () => {
    const cache = await createConnected()
    const guard = vi.fn(toTicket)
    h.client.get.mockResolvedValue(null)

    await expect(cache.getAs('ticket:t1', guard)).resolves.toBeNull()
    expect(guard).not.toHaveBeenCalled()
  })

  it('Redis 不可用时降级读内存，仍走同一套校验', async () => {
    const cache = await createConnected()
    h.client.setEx.mockRejectedValueOnce(new Error('write failed'))
    await cache.set('ticket:mem', { userId: 'u2', expiresAt: 2000 })
    h.client.get.mockRejectedValue(new Error('connection lost'))

    await expect(cache.getAs('ticket:mem', toTicket)).resolves.toEqual({
      userId: 'u2',
      expiresAt: 2000,
    })
  })
})

describe('getAndDeleteAs：消费一次性凭据', () => {
  it('结构合法时返回并删除', async () => {
    const cache = await createConnected()
    h.client.getDel.mockResolvedValue(JSON.stringify({ userId: 'u1', expiresAt: 1000 }))

    await expect(cache.getAndDeleteAs('ticket:t1', toTicket)).resolves.toEqual({
      userId: 'u1',
      expiresAt: 1000,
    })
    expect(h.client.getDel).toHaveBeenCalledWith('promo:ticket:t1')
  })

  it('结构不符时同样消费掉并返回 null（不留下可重复使用的脏键）', async () => {
    const cache = await createConnected()
    h.client.getDel.mockResolvedValue(JSON.stringify({ userId: 1 }))

    await expect(cache.getAndDeleteAs('ticket:t1', toTicket)).resolves.toBeNull()
    expect(h.client.getDel).toHaveBeenCalledTimes(1)
  })

  it('坏 JSON 按未命中处理', async () => {
    const cache = await createConnected()
    h.client.getDel.mockResolvedValue('not-json')

    await expect(cache.getAndDeleteAs('ticket:t1', toTicket)).resolves.toBeNull()
  })
})

describe('get / getAndDelete：保留未校验读取的既有语义', () => {
  it('合法 JSON 原样返回，坏 JSON 按未命中而不是抛错', async () => {
    const cache = await createConnected()
    h.client.get.mockResolvedValue(JSON.stringify({ a: 1 }))
    await expect(cache.get<{ a: number }>('k1')).resolves.toEqual({ a: 1 })

    h.client.get.mockResolvedValue('broken{')
    await expect(cache.get<{ a: number }>('k1')).resolves.toBeNull()
  })

  it('getAndDelete 消费后返回原值，键不存在返回 null', async () => {
    const cache = await createConnected()
    h.client.getDel.mockResolvedValue(JSON.stringify({ a: 1 }))
    await expect(cache.getAndDelete<{ a: number }>('k1')).resolves.toEqual({ a: 1 })

    h.client.getDel.mockResolvedValue(null)
    await expect(cache.getAndDelete<{ a: number }>('k1')).resolves.toBeNull()
  })
})
