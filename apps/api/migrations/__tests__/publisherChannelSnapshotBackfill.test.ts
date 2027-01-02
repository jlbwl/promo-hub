import { describe, expect, it, vi } from 'vitest'
import type { Knex } from 'knex'
import { down, up } from '../20270102094500_publisher_channel_snapshot_backfill.js'

describe('migration 20270102094500 团队放单渠道快照回填', () => {
  it('先统一应收域排序规则，再同步上架审核与三类结算记录，只改展示名', async () => {
    const knex = { raw: vi.fn(async () => [{ affectedRows: 1 }]) }

    await up(knex as unknown as Knex)

    expect(knex.raw).toHaveBeenCalledTimes(6)
    expect(knex.raw.mock.calls.slice(0, 2)).toEqual([
      [
        'ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
        ['platform_receipts'],
      ],
      [
        'ALTER TABLE ?? CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
        ['platform_receipt_adjustments'],
      ],
    ])
    const sqls = knex.raw.mock.calls.slice(2).map((call) => String(call[0]))
    for (const table of [
      'product_listing_requests',
      'settlement_batches',
      'platform_receipts',
      'team_tail_settlements',
    ]) {
      expect(sqls.some((sql) => sql.includes(`UPDATE ${table}`))).toBe(true)
    }
    for (const sql of sqls) {
      expect(sql).toContain('JOIN publisher_profiles')
      expect(sql).toContain('JOIN managers AS m ON m.id = p.managerId')
      expect(sql).toContain('= m.name')
      const setClause = sql.split('SET ')[1].split(' WHERE')[0]
      expect(setClause).not.toMatch(/amount|status\s*=|teamName\s*=|managerId\s*=/i)
      // 不比较两张表的文本列：生产可能分别为 0900_ai_ci / unicode_ci，直接 <> 会报 1267
      expect(sql).not.toMatch(/r\.\w+\s*<>\s*m\.\w+/)
    }
  })

  it('down 为空操作', async () => {
    await expect(down()).resolves.toBeUndefined()
  })
})
