/**
 * 我的排单数据层：队列读口径、序号维护（最大值 +1 / 前移 / 批量重排）与越权保护。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const connQuery = vi.fn()
const conn = { query: connQuery }

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: (fn: (c: unknown) => Promise<unknown>) => fn(conn),
}))

vi.mock('../../utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { query } from '../../db.js'
import {
  appendQueueItem,
  completeQueueItem,
  pruneUnavailableQueueItems,
  readPendingQueueEntries,
  removeQueueItem,
  removeQueueItemsByProductId,
  reorderQueue,
} from '../orderQueue.js'

/** 事务内 SQL 调用序列（只取 sql 字符串，便于断言顺序与内容） */
const connSql = () => connQuery.mock.calls.map((call) => String(call[0]))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('readPendingQueueEntries', () => {
  it('只取 pending 行、按 sortOrder 升序，并左连产品取摘要', async () => {
    vi.mocked(query).mockResolvedValue([
      {
        id: 'q1',
        productId: 'p1',
        sortOrder: 0,
        productStatus: 'published',
        productTitle: '产品A',
        productCoverImage: 'c.png',
        productPrice: 10,
        productPriceCents: 1000,
        productPrepayRatio: '30.00',
      },
      {
        id: 'q2',
        productId: 'p2',
        sortOrder: 1,
        productStatus: null,
        productTitle: null,
        productCoverImage: null,
        productPrice: null,
        productPriceCents: null,
        productPrepayRatio: null,
      },
    ])

    const rows = await readPendingQueueEntries('u1')

    const [sql, params] = vi.mocked(query).mock.calls[0]
    expect(String(sql)).toContain('LEFT JOIN products')
    expect(String(sql)).toContain("q.status = 'pending'")
    expect(String(sql)).toContain('ORDER BY q.sortOrder ASC')
    expect(params).toEqual(['u1'])

    // 价格以分为准；预付比例转数字
    expect(rows[0].productPrice).toBe(10)
    expect(rows[0].productPrepayRatio).toBe(30)
    // 产品已删除：状态归一成空串（controller 据此按「产品不可用」处理）
    expect(rows[1].productStatus).toBe('')
  })
})

describe('appendQueueItem', () => {
  it('sortOrder = 当前 pending 最大值 + 1，插入为 pending', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[]]
      if (sql.includes('MAX(sortOrder)')) return [[{ maxOrder: 4 }]]
      return [{}]
    })

    const result = await appendQueueItem('u1', 'p9')

    expect(result).toMatchObject({ ok: true, sortOrder: 5 })
    const insertCall = connQuery.mock.calls.find((call) => String(call[0]).includes('INSERT INTO order_queue'))
    expect(insertCall).toBeTruthy()
    expect(insertCall?.[1]).toEqual([expect.any(String), 'u1', 'p9', 5])
  })

  it('空队列时第一个插入 sortOrder = 0', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[]]
      if (sql.includes('MAX(sortOrder)')) return [[{ maxOrder: null }]]
      return [{}]
    })

    const result = await appendQueueItem('u1', 'p1')

    expect(result).toMatchObject({ ok: true, sortOrder: 0 })
  })

  it('同产品已有 pending 时返回 duplicate，不再插入', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[{ id: 'q1' }]]
      return [{}]
    })

    const result = await appendQueueItem('u1', 'p1')

    expect(result).toEqual({ ok: false, reason: 'duplicate' })
    expect(connSql().some((sql) => sql.includes('INSERT INTO order_queue'))).toBe(false)
  })

  it('已完成过的产品可以重新加入，排到队尾（只检查 pending 是否重复）', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[]]
      if (sql.includes('MAX(sortOrder)')) return [[{ maxOrder: 2 }]]
      return [{}]
    })

    const result = await appendQueueItem('u1', 'p1')

    expect(result).toMatchObject({ ok: true, sortOrder: 3 })
    // 存在性检查必须限定 pending：done 行不阻止重新排队
    const existenceSql = connSql().find((sql) => sql.includes('productId = ?'))
    expect(existenceSql).toContain("status = 'pending'")
  })

  it('pending 已达上限时返回 limit，不插入也不静默丢弃', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[]]
      if (sql.includes('COUNT(1)')) return [[{ count: 50 }]]
      return [{}]
    })

    const result = await appendQueueItem('u1', 'p1')

    expect(result).toEqual({ ok: false, reason: 'limit' })
    expect(connSql().some((sql) => sql.includes('INSERT INTO order_queue'))).toBe(false)
  })

  it('并发下唯一索引冲突按 duplicate 处理，不抛 500', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('productId = ?')) return [[]]
      if (sql.includes('MAX(sortOrder)')) return [[{ maxOrder: 0 }]]
      if (sql.includes('INSERT INTO order_queue')) {
        throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' })
      }
      return [{}]
    })

    await expect(appendQueueItem('u1', 'p1')).resolves.toEqual({ ok: false, reason: 'duplicate' })
  })
})

describe('removeQueueItem / completeQueueItem', () => {
  it('移出：删除本人行后，只把本人在该序号之后的 pending 行前移', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id, sortOrder')) return [[{ id: 'q2', sortOrder: 1 }]]
      return [{}]
    })

    const result = await removeQueueItem('u1', 'q2')

    expect(result).toBe('ok')
    const shiftCall = connQuery.mock.calls.find((call) => String(call[0]).includes('sortOrder = sortOrder - 1'))
    expect(shiftCall).toBeTruthy()
    expect(String(shiftCall?.[0])).toContain("status = 'pending'")
    expect(shiftCall?.[1]).toEqual(['u1', 1])
  })

  it('移出：不属于本人 / 已完成的排单一律 not_found', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('FROM users')) return [[{ id: 'u1' }]]
      if (sql.includes('SELECT id, sortOrder')) return [[]]
      return [{}]
    })

    await expect(removeQueueItem('u1', 'q9')).resolves.toBe('not_found')
    expect(connSql().some((sql) => sql.includes('DELETE FROM order_queue'))).toBe(false)
  })

  it('完成：先清掉同产品旧的 done 行（唯一索引含 status），再转 done 并前移后续行', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id, productId, sortOrder')) {
        return [[{ id: 'q1', productId: 'p1', sortOrder: 0 }]]
      }
      return [{}]
    })

    const result = await completeQueueItem('u1', 'q1')

    expect(result).toBe('ok')
    const deleteDoneCall = connQuery.mock.calls.find(
      (call) => String(call[0]).includes('DELETE FROM order_queue') && String(call[0]).includes("status = 'done'")
    )
    expect(deleteDoneCall).toBeTruthy()
    expect(deleteDoneCall?.[1]).toEqual(['u1', 'p1', 'q1'])
    const doneCall = connQuery.mock.calls.find((call) => String(call[0]).includes("SET status = 'done'"))
    expect(doneCall).toBeTruthy()
    expect(String(doneCall?.[0])).toContain('WHERE id = ? AND userId = ?')
    const shiftCall = connQuery.mock.calls.find((call) => String(call[0]).includes('sortOrder = sortOrder - 1'))
    expect(shiftCall?.[1]).toEqual(['u1', 0])
  })

  it('队列变更都会先按 user 维度加锁（users 行锁 + 队列行锁）', async () => {
    connQuery.mockImplementation(() => [[{}]])

    await completeQueueItem('u1', 'q1')

    const sqls = connSql()
    expect(sqls[0]).toContain('FROM users')
    expect(sqls[0]).toContain('FOR UPDATE')
    expect(sqls[1]).toContain('FROM order_queue')
    expect(sqls[1]).toContain('FOR UPDATE')
  })
})

describe('下架清理', () => {
  it('下架出口：删除所有用户该产品的 pending 行，并把受影响用户序号压回连续', async () => {
    let deleteCount = 0
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT DISTINCT userId')) return [[{ userId: 'u1' }, { userId: 'u2' }]]
      if (sql.includes('FROM users')) return [[{ id: 'u' }]]
      if (sql.startsWith('DELETE FROM order_queue')) {
        deleteCount += 1
        // 第一个用户删到 1 条，第二个用户没有可删的（返回 0 不应触发重排）
        return [{ affectedRows: deleteCount === 1 ? 1 : 0 }]
      }
      if (sql.includes('SELECT id FROM order_queue')) return [[{ id: 'q9' }]]
      return [{}]
    })

    const removed = await removeQueueItemsByProductId('p1')

    expect(removed).toBe(1)
    const normalizeCalls = connSql().filter((sql) => sql.includes('CASE id'))
    expect(normalizeCalls).toHaveLength(1)
  })

  it('下架出口：加锁顺序与其它队列操作一致（users 行锁在前）', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT DISTINCT userId')) return [[{ userId: 'u1' }]]
      return [{}]
    })

    await removeQueueItemsByProductId('p1')

    const sqls = connSql()
    expect(sqls[0]).toContain('SELECT DISTINCT userId')
    expect(sqls[1]).toContain('FROM users')
    expect(sqls[2]).toContain('FROM order_queue')
  })

  it('读取时兜底清理：只删「产品不存在 / 非 published」的 pending 行，并压回连续序号', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('DELETE q FROM order_queue')) return [{ affectedRows: 2 }]
      if (sql.includes('SELECT id FROM order_queue')) return [[{ id: 'q5' }, { id: 'q6' }]]
      return [{}]
    })

    const removed = await pruneUnavailableQueueItems('u1')

    expect(removed).toBe(2)
    const deleteSql = connSql().find((sql) => sql.startsWith('DELETE q FROM order_queue'))
    expect(deleteSql).toContain('LEFT JOIN products')
    expect(deleteSql).toContain("p.status <> 'published'")
    expect(deleteSql).toContain("q.status = 'pending'")
    // 剩余条目按新顺序写回 0..n-1
    const caseCall = connQuery.mock.calls.find((call) => String(call[0]).includes('CASE id'))
    expect(caseCall?.[1]).toEqual(['q5', 0, 'q6', 1, 'u1'])
  })

  it('读取时兜底清理：队列本来干净时不写序号', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.startsWith('DELETE q FROM order_queue')) return [{ affectedRows: 0 }]
      return [{}]
    })

    await expect(pruneUnavailableQueueItems('u1')).resolves.toBe(0)
    expect(connSql().some((sql) => sql.includes('CASE id'))).toBe(false)
  })
})

describe('reorderQueue', () => {
  const pendingRows = [[{ id: 'q1' }, { id: 'q2' }]]

  it('集合与当前 pending 不一致（数量少）时 mismatch，不写库', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id FROM order_queue')) return pendingRows
      return [{}]
    })

    await expect(reorderQueue('u1', ['q1'])).resolves.toBe('mismatch')
    expect(connSql().some((sql) => sql.includes('CASE id'))).toBe(false)
  })

  it('含他人 / 不存在的 id 时 mismatch', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id FROM order_queue')) return pendingRows
      return [{}]
    })

    await expect(reorderQueue('u1', ['q1', 'q_other'])).resolves.toBe('mismatch')
  })

  it('集合一致时按传入顺序写回 0..n-1', async () => {
    connQuery.mockImplementation((sql: string) => {
      if (sql.includes('SELECT id FROM order_queue')) return pendingRows
      return [{}]
    })

    await expect(reorderQueue('u1', ['q2', 'q1'])).resolves.toBe('ok')

    const caseCall = connQuery.mock.calls.find((call) => String(call[0]).includes('CASE id'))
    expect(caseCall).toBeTruthy()
    // CASE 参数按「id, 新序号」成对展开，最后补 userId 限定范围
    expect(caseCall?.[1]).toEqual(['q2', 0, 'q1', 1, 'u1'])
    expect(String(caseCall?.[0])).toContain("status = 'pending'")
  })
})
