import { describe, expect, it, vi } from 'vitest'
import type { PoolConnection } from 'mysql2/promise'
import {
  publisherChannelNameOf,
  syncPublisherChannelNameTx,
} from '../PublisherChannelService.js'

describe('publisherChannelNameOf', () => {
  it('使用用户团队标识生成渠道名称', () => {
    expect(publisherChannelNameOf('金卢比3503', 'u_abcdef')).toBe('团队渠道_金卢比3503')
  })

  it('归一化团队名空白，并在无团队名时回退用户 ID 尾号', () => {
    expect(publisherChannelNameOf('  金卢比　3503  ', 'u_abcdef')).toBe('团队渠道_金卢比 3503')
    expect(publisherChannelNameOf('', 'u_abcdef')).toBe('团队渠道_abcdef')
  })

  it('按 Unicode 字符限制在 managers 名称字段长度内', () => {
    const result = publisherChannelNameOf(`${'团'.repeat(194)}😀`, 'u1')
    expect(Array.from(result)).toHaveLength(200)
    expect(result.endsWith('😀')).toBe(true)
  })
})

describe('syncPublisherChannelNameTx', () => {
  it('团队改名时同步其放单账号 username/name，不改 managers.teamName', async () => {
    const conn = { query: vi.fn(async () => [{ affectedRows: 1 }]) }

    await syncPublisherChannelNameTx(
      conn as unknown as PoolConnection,
      'u_abcdef',
      '金卢比3503'
    )

    expect(conn.query).toHaveBeenCalledTimes(5)
    const [sql, params] = conn.query.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain('JOIN publisher_profiles')
    expect(sql).toContain('m.username = ?, m.name = ?')
    expect(sql).not.toContain('m.teamName =')
    expect(params).toEqual(['团队渠道_金卢比3503', '团队渠道_金卢比3503', 'u_abcdef'])

    const snapshotSql = conn.query.mock.calls.slice(1).map((call) => String(call[0]))
    for (const table of [
      'product_listing_requests',
      'settlement_batches',
      'platform_receipts',
      'team_tail_settlements',
    ]) {
      expect(snapshotSql.some((item) => item.includes(`UPDATE ${table}`))).toBe(true)
    }
    for (const call of conn.query.mock.calls.slice(1)) {
      expect(call[1]).toEqual(['团队渠道_金卢比3503', 'u_abcdef', '团队渠道_金卢比3503'])
    }
  })
})
