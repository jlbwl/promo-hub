import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../db.js', () => ({
  query: vi.fn(),
}))

import { query } from '../../db.js'
import {
  getManagerDeletionBlockers,
  getUserDeletionBlockers,
  formatDeletionBlockedMessage,
} from '../DeletionGuardService.js'

const mockQuery = vi.mocked(query)

/** 按 SQL 中的表名返回对应统计行，并记录 SQL 便于断言过滤口径 */
const stubCounts = (tables: Record<string, Array<{ ownerId: string; count: number | string }>>) => {
  const sqls: string[] = []
  mockQuery.mockImplementation((async (sql: string) => {
    sqls.push(sql)
    const table = Object.keys(tables).find(name => new RegExp(`FROM ${name}\\b`).test(sql))
    return table ? tables[table] : []
  }) as never)
  return sqls
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('渠道删除前的关联业务数据统计', () => {
  it('按订单/佣金/结算批次/产品分别统计并合并', async () => {
    const sqls = stubCounts({
      orders: [{ ownerId: 'm1', count: '3' }],
      commissions: [{ ownerId: 'm1', count: 2 }],
      settlement_batches: [],
      products: [{ ownerId: 'm2', count: '1' }],
    })

    const blockers = await getManagerDeletionBlockers(['m1', 'm2'])

    expect(blockers.get('m1')).toEqual([
      { label: '有效订单', count: 3 },
      { label: '佣金记录', count: 2 },
    ])
    expect(blockers.get('m2')).toEqual([{ label: '渠道产品', count: 1 }])

    // 口径：排除软删除与合并去重订单、排除已撤销结算批次
    expect(sqls.some(sql => sql.includes('FROM orders') && sql.includes('deleted = 0') && sql.includes("status <> 'merged'"))).toBe(true)
    expect(sqls.some(sql => sql.includes('FROM settlement_batches') && sql.includes("status <> 'canceled'"))).toBe(true)
  })

  it('没有任何关联数据时不返回阻塞项', async () => {
    stubCounts({ orders: [], commissions: [], settlement_batches: [], products: [] })

    const blockers = await getManagerDeletionBlockers(['m1'])

    expect(blockers.size).toBe(0)
  })

  it('空 ID 列表不查询数据库', async () => {
    const blockers = await getManagerDeletionBlockers([])

    expect(blockers.size).toBe(0)
    expect(mockQuery).not.toHaveBeenCalled()
  })
})

describe('团队删除前的关联业务数据统计', () => {
  it('统计有效订单、佣金与有效结算明细', async () => {
    const sqls = stubCounts({
      orders: [{ ownerId: 'u1', count: 1 }],
      commissions: [{ ownerId: 'u1', count: 4 }],
      settlement_items: [{ ownerId: 'u1', count: 2 }],
    })

    const blockers = await getUserDeletionBlockers(['u1'])

    expect(blockers.get('u1')).toEqual([
      { label: '有效订单', count: 1 },
      { label: '佣金记录', count: 4 },
      { label: '结算明细', count: 2 },
    ])
    expect(sqls.some(sql => sql.includes('FROM orders') && sql.includes('deleted = 0') && sql.includes("status <> 'merged'"))).toBe(true)
    expect(sqls.some(sql => sql.includes('FROM settlement_items') && sql.includes('active = 1'))).toBe(true)
  })
})

describe('拒绝删除的可读原因', () => {
  it('汇总总条数并逐项列出关联数据', () => {
    const message = formatDeletionBlockedMessage('渠道', '华南二区', [
      { label: '有效订单', count: 3 },
      { label: '佣金记录', count: 2 },
    ])

    expect(message).toContain('渠道「华南二区」')
    expect(message).toContain('存在 5 条关联业务数据')
    expect(message).toContain('有效订单 3 条')
    expect(message).toContain('佣金记录 2 条')
    expect(message).toContain('不允许删除')
    expect(message).toContain('启用/禁用')
  })
})
