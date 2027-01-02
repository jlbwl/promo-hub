import { describe, expect, it, vi } from 'vitest'
import type { Knex } from 'knex'
import { down, up } from '../20270102093000_publisher_channel_name_backfill.js'

describe('migration 20270102093000 团队放单渠道名称回填', () => {
  it('只回填放单账号的 username/name，并按用户团队名生成', async () => {
    const knex = { raw: vi.fn(async () => [{ affectedRows: 2 }]) }

    await up(knex as unknown as Knex)

    const sql = knex.raw.mock.calls[0][0] as string
    expect(sql).toContain('UPDATE managers AS m')
    expect(sql).toContain('JOIN publisher_profiles AS p ON p.managerId = m.id')
    expect(sql).toContain('JOIN users AS u ON u.id = p.userId')
    expect(sql).toContain("CONCAT('团队渠道_'")
    expect(sql).toContain('TRIM(u.teamName)')
    expect(sql).toContain('m.username =')
    expect(sql).toContain('m.name =')
    expect(sql).not.toContain('m.teamName =')
    expect(sql).not.toMatch(/UPDATE (orders|users|publisher_profiles)/)
  })

  it('down 为空操作', async () => {
    await expect(down()).resolves.toBeUndefined()
  })
})
