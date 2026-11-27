import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbMock = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }))

vi.mock('../../db.js', () => dbMock)

import { CategoryService } from '../CategoryService.js'

const CATEGORY = {
  id: 'cat-1',
  name: '测试分类',
  value: 'test',
  sort: 0,
  status: 'active' as const,
  createdAt: '2026-11-28 00:30:00',
  updatedAt: '2026-11-28 00:30:00',
}

const BEIJING_NOW = '2026-11-28 00:30:00'

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  // UTC 16:30 = 北京时间次日 00:30，进程 TZ 不应影响结果
  vi.setSystemTime(new Date('2026-11-27T16:30:00.000Z'))
  dbMock.query.mockResolvedValue([])
  dbMock.queryOne.mockResolvedValue(CATEGORY)
})

afterEach(() => {
  vi.useRealTimers()
})

function allQueryParams(): unknown[] {
  return dbMock.query.mock.calls.flatMap(call => (call[1] as unknown[]) ?? [])
}

describe('CategoryService 时间口径', () => {
  it('createCategory 写入北京时间墙钟', async () => {
    const service = new CategoryService()

    await service.createCategory('测试分类', 'test')

    const params = dbMock.query.mock.calls[0][1] as unknown[]
    expect(params.slice(-2)).toEqual([BEIJING_NOW, BEIJING_NOW])
  })

  it('updateCategory 写入北京时间墙钟', async () => {
    const service = new CategoryService()

    await service.updateCategory('cat-1', { name: '新名字' })

    expect(allQueryParams()).toContain(BEIJING_NOW)
  })

  it('archiveCategory 写入北京时间墙钟', async () => {
    const service = new CategoryService()

    await service.archiveCategory('cat-1')

    expect(allQueryParams()).toContain(BEIJING_NOW)
  })
})
