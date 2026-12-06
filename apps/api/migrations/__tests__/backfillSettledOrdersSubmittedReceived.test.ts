import { describe, it, expect, vi } from 'vitest'
import type { Knex } from 'knex'
import { up, down } from '../20261206133131_backfill_settled_orders_submitted_received.js'

/**
 * 存量「上线前已发放、但仍未交单未收单」回填迁移的口径与安全性测试。
 * knex 以最小假对象模拟：schema.hasColumn + raw（按 SQL 内容分发返回值）。
 */
interface RawCall {
  sql: string
  params?: unknown[]
}

interface EligibleRow {
  id: string
  submittedAt: string | null
  settledAt: string
}

function setupKnex(opts: {
  hasColumns?: boolean
  rows?: EligibleRow[]
  after?: number
  verify?: number
}) {
  const calls: RawCall[] = []
  let countCalls = 0
  const knex = {
    schema: {
      hasColumn: vi.fn(async () => opts.hasColumns !== false),
    },
    raw: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params })
      if (sql.includes('JOIN daily_order_receipts')) {
        return [[{ cnt: opts.verify ?? opts.rows?.length ?? 0 }]]
      }
      if (sql.includes('COUNT(*) AS cnt')) {
        countCalls += 1
        // 第一次 COUNT 是回填前，第二次是回填后
        return [[{ cnt: countCalls === 1 ? (opts.rows?.length ?? 0) : (opts.after ?? 0) }]]
      }
      if (sql.includes('FOR UPDATE')) {
        return [opts.rows ?? []]
      }
      return [{ affectedRows: 1 }]
    }),
  }
  return { knex: knex as unknown as Knex, calls }
}

const ROWS: EligibleRow[] = [
  { id: 'o_1', submittedAt: null, settledAt: '2026-07-11 07:49:39' },
  { id: 'o_2', submittedAt: null, settledAt: '2026-08-11 22:41:56' },
]

describe('migration 20261206133131 上线前已发放订单回填交单/收单', () => {
  it('正常回填只写状态字段，收单标记为 system_backfill', async () => {
    const { knex, calls } = setupKnex({ rows: ROWS, after: 0, verify: 2 })

    await up(knex)

    const update = calls.find((c) => c.sql.includes('UPDATE orders'))
    expect(update).toBeTruthy()
    expect(update!.sql).toContain('submitted = 1')
    expect(update!.sql).toContain('submittedAt = COALESCE(submittedAt, settledAt)')
    // 防止 MySQL ON UPDATE 自动刷新业务时间
    expect(update!.sql).toContain('updatedAt = updatedAt')
    // SET 子句不触碰状态机/金额/佣金字段
    const setClause = update!.sql.split('SET')[1].split('WHERE')[0]
    expect(setClause).not.toMatch(/status|commission|productPrice|amount/i)

    const insert = calls.find((c) => c.sql.includes('INSERT INTO daily_order_receipts'))
    expect(insert).toBeTruthy()
    expect(insert!.sql).toContain('ON DUPLICATE KEY UPDATE')
    expect(insert!.params).toContain('system_backfill')
    expect(insert!.params).toContain('历史数据回填')
    // 收单时间取原 settledAt
    expect(insert!.params).toContain('2026-07-11 07:49:39')

    // 口径：上线前已发放 + 未交单 + 未删除 + 无收单记录（锁定候选集的 SELECT）
    const select = calls.find((c) => c.sql.includes('FOR UPDATE'))
    expect(select).toBeTruthy()
    expect(select!.sql).toContain("o.status = 'settled'")
    expect(select!.sql).toContain('o.submitted = 0')
    expect(select!.sql).toContain('o.deleted = 0')
    expect(select!.sql).toContain('o.settledAt < ?')
    expect(select!.sql).toContain('NOT EXISTS (SELECT 1 FROM daily_order_receipts')
    expect(select!.params).toContain('2026-12-05 23:06:18')
  })

  it('无待回填订单时跳过 UPDATE/INSERT（幂等空跑）', async () => {
    const { knex, calls } = setupKnex({ rows: [], after: 0 })

    await up(knex)

    expect(calls.some((c) => c.sql.includes('UPDATE orders'))).toBe(false)
    expect(calls.some((c) => c.sql.includes('INSERT INTO daily_order_receipts'))).toBe(false)
  })

  it('回填后仍有残留时抛错（knex 事务整体回滚）', async () => {
    const { knex } = setupKnex({ rows: ROWS, after: 1 })
    await expect(up(knex)).rejects.toThrow('回填未完成')
  })

  it('校验未达到已交单+已收单时抛错', async () => {
    const { knex } = setupKnex({ rows: ROWS, after: 0, verify: 1 })
    await expect(up(knex)).rejects.toThrow('校验失败')
  })

  it('缺少 submitted/submittedAt 列时拒绝执行且不写库', async () => {
    const { knex, calls } = setupKnex({ hasColumns: false })
    await expect(up(knex)).rejects.toThrow('缺少 orders.submitted')
    expect(calls.some((c) => c.sql.includes('UPDATE orders'))).toBe(false)
  })

  it('down 只回滚 system_backfill 收单记录并复位交单标记', async () => {
    const calls: RawCall[] = []
    const knex = {
      raw: vi.fn(async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params })
        if (sql.includes('SELECT orderId FROM daily_order_receipts')) {
          return [[{ orderId: 'o_1' }, { orderId: 'o_2' }]]
        }
        return [{ affectedRows: 2 }]
      }),
    } as unknown as Knex

    await down(knex)

    const del = calls.find((c) => c.sql.includes('DELETE FROM daily_order_receipts'))
    expect(del).toBeTruthy()
    expect(del!.sql).toContain('markedBy = ?')
    expect(del!.params).toEqual(['system_backfill'])
    const reset = calls.find((c) => c.sql.includes('SET submitted = 0'))
    expect(reset).toBeTruthy()
    expect(reset!.sql).toContain('submittedAt = NULL')
  })

  it('down 无本迁移记录时为空操作', async () => {
    const calls: string[] = []
    const knex = {
      raw: vi.fn(async (sql: string) => {
        calls.push(sql)
        return [[]]
      }),
    } as unknown as Knex

    await down(knex)

    expect(calls.some((sql) => sql.includes('DELETE FROM daily_order_receipts'))).toBe(false)
  })
})
