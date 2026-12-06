import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Knex } from 'knex'
import { up, down } from '../20261206120000_backfill_received_orders_submitted.js'

/**
 * 存量「已收单未交单」回填迁移的口径与安全性测试。
 * knex 以最小假对象模拟：schema.hasColumn + raw（按 SQL 内容分发返回值）。
 */
interface RawCall {
  sql: string
}

function setupKnex(opts: { hasColumns?: boolean; before?: number; after?: number }) {
  const calls: RawCall[] = []
  let countCalls = 0
  const knex = {
    schema: {
      hasColumn: vi.fn(async () => opts.hasColumns !== false),
    },
    raw: vi.fn(async (sql: string) => {
      calls.push({ sql })
      if (sql.includes('COUNT(*)')) {
        countCalls += 1
        // 第一次 COUNT 是回填前，第二次是回填后
        return [[{ cnt: countCalls === 1 ? (opts.before ?? 0) : (opts.after ?? 0) }]]
      }
      return [{ affectedRows: opts.before ?? 0 }]
    }),
  }
  return { knex: knex as unknown as Knex, calls }
}

describe('migration 20261206120000 已收单回填已交单', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('回填 UPDATE 只改交单标记字段，口径与列表展示一致', async () => {
    const { knex, calls } = setupKnex({ before: 5, after: 0 })

    await up(knex)

    const update = calls.find((c) => c.sql.includes('UPDATE orders'))
    expect(update).toBeTruthy()
    // 只写交单状态字段：submitted=1，submittedAt 缺失时取收单时间、已有则保留
    expect(update!.sql).toContain('o.submitted = 1')
    expect(update!.sql).toContain('o.submittedAt = COALESCE(o.submittedAt, r.markedAt)')
    expect(update!.sql).not.toMatch(/commission|amount|price|status\s*=/i)
    // 口径：收单表存在记录 + 未交单 + 未删除 + 未合并
    expect(update!.sql).toContain('EXISTS (SELECT 1 FROM daily_order_receipts')
    expect(update!.sql).toContain('o.submitted = 0')
    expect(update!.sql).toContain('o.deleted = 0')
    expect(update!.sql).toContain("o.status <> 'merged'")
  })

  it('回填后仍有残留时抛错（knex 事务整体回滚）', async () => {
    const { knex } = setupKnex({ before: 5, after: 2 })
    await expect(up(knex)).rejects.toThrow('回填未完成')
  })

  it('缺少 submitted 列时拒绝执行且不写库', async () => {
    const { knex, calls } = setupKnex({ hasColumns: false })
    await expect(up(knex)).rejects.toThrow('缺少 orders.submitted')
    expect(calls.some((c) => c.sql.includes('UPDATE orders'))).toBe(false)
  })

  it('无待回填订单时跳过 UPDATE（幂等空跑）', async () => {
    const { knex, calls } = setupKnex({ before: 0, after: 0 })
    await up(knex)
    expect(calls.some((c) => c.sql.includes('UPDATE orders'))).toBe(false)
  })

  it('down 为空操作（回填不可逆，恢复走发布前快照）', async () => {
    await expect(down()).resolves.toBeUndefined()
  })
})
