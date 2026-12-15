/**
 * 派单快照 → 用户端变更标签：只取最近两份快照对比，不足两份不产出标签。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
}))

import { query } from '../../db.js'
import { readDispatchTagByProductId, readRecentDispatchSnapshotItems } from '../dispatchSnapshot.js'

const mockQuery = vi.mocked(query)

const snapshotRow = (items: unknown[]) => ({ items: JSON.stringify(items) })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('readRecentDispatchSnapshotItems', () => {
  it('按最新在前返回快照 items，并限制查询条数', async () => {
    mockQuery.mockResolvedValue([
      snapshotRow([{ id: 'p1', price: 12, options: [] }]),
      snapshotRow([{ id: 'p1', price: 10, options: [] }]),
    ] as never)

    const snapshots = await readRecentDispatchSnapshotItems(2)

    expect(snapshots).toHaveLength(2)
    expect(snapshots[0][0]).toMatchObject({ id: 'p1', price: 12 })
    expect(String(mockQuery.mock.calls[0][0])).toContain('ORDER BY id DESC LIMIT 2')
  })

  it('items 非法 JSON 时按空数组处理，不抛错', async () => {
    mockQuery.mockResolvedValue([{ items: 'not-json' }] as never)
    await expect(readRecentDispatchSnapshotItems(2)).resolves.toEqual([[]])
  })
})

describe('readDispatchTagByProductId', () => {
  it('对比最近两份快照产出 productId → 标签', async () => {
    mockQuery.mockResolvedValue([
      snapshotRow([
        { id: 'p1', price: 12, options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a' }] },
        { id: 'p2', price: 10, options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a' }] },
      ]),
      snapshotRow([
        { id: 'p1', price: 10, options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a' }] },
        { id: 'p2', price: 10, options: [{ label: '标准单', limit: '10', redirectUrl: 'https://a' }] },
      ]),
    ] as never)

    const tags = await readDispatchTagByProductId()

    expect(tags.get('p1')).toBe('price_up')
    expect(tags.has('p2')).toBe(false)
  })

  it('首次派单只有一份快照时不产出标签', async () => {
    mockQuery.mockResolvedValue([
      snapshotRow([{ id: 'p1', price: 10, options: [] }]),
    ] as never)

    const tags = await readDispatchTagByProductId()
    expect(tags.size).toBe(0)
  })
})
