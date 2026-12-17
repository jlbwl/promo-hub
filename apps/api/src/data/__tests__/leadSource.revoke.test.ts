import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 撤回/删除的数据层：一次事务内完成墓碑、清 PII、解除渠道归因与审计；
 * 幂等命中不重复改写，但仍写一条审计。
 */

vi.mock('../../db.js', () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  withTransaction: vi.fn(),
}))

import { queryOne, withTransaction } from '../../db.js'
import { findLeadForRevoke, revokeLeadSource } from '../leadSource.js'

const PHONE_HASH = 'h'.repeat(64)

interface ExecCall {
  sql: string
  params: unknown[]
}

function fakeConn(rows: Array<{ leadId: string; phoneHash: string | null; revokedAt: string | null }>) {
  const calls: ExecCall[] = []
  const execute = vi.fn(async (sql: string, params: unknown[]) => {
    calls.push({ sql, params })
    if (sql.trim().startsWith('SELECT')) return [rows]
    return [{ affectedRows: 1 }]
  })
  vi.mocked(withTransaction).mockImplementation(async (fn) =>
    fn({ execute } as unknown as Parameters<typeof fn>[0])
  )
  return calls
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('findLeadForRevoke', () => {
  it('返回 phoneHash 与是否已撤回；不存在返回 null', async () => {
    vi.mocked(queryOne)
      .mockResolvedValueOnce({ leadId: 'lead_1', phoneHash: PHONE_HASH, consentRevokedAt: null })
      .mockResolvedValueOnce(null)

    await expect(findLeadForRevoke('lead_1')).resolves.toEqual({
      leadId: 'lead_1',
      phoneHash: PHONE_HASH,
      alreadyRevoked: false,
    })
    await expect(findLeadForRevoke('missing')).resolves.toBeNull()
  })
})

describe('revokeLeadSource', () => {
  it('墓碑 + 清 PII + 解除 users 渠道归因 + 写审计（同一事务）', async () => {
    const calls = fakeConn([{ leadId: 'lead_1', phoneHash: PHONE_HASH, revokedAt: null }])

    const result = await revokeLeadSource({
      leadId: 'lead_1',
      actorId: 'admin_1',
      actorRole: 'admin',
      reason: '用户要求删除',
      reasonNote: '电话要求',
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0',
    })

    expect(result).toMatchObject({ revoked: true, alreadyRevoked: false })
    expect(result.clearedFields).toContain('phoneHash')

    const update = calls.find((call) => call.sql.includes('UPDATE lead_source'))
    expect(update?.sql).toContain("status = 'revoked'")
    expect(update?.sql).toContain('phoneEnc = NULL')
    expect(update?.sql).toContain('phoneHash = NULL')
    expect(update?.params).toEqual(['lead_1'])

    const users = calls.find((call) => call.sql.includes('UPDATE users'))
    expect(users?.sql).not.toContain('phone =')
    expect(users?.params).toEqual([PHONE_HASH])

    const audit = calls.find((call) => call.sql.includes('INSERT INTO lead_pii_access_log'))
    expect(audit?.params).toEqual([
      'lead_1',
      'admin_1',
      'admin',
      'revoke_consent',
      '用户要求删除',
      '电话要求',
      '203.0.113.9',
      'Mozilla/5.0',
    ])
    // 审计里不允许出现号码或哈希
    expect(JSON.stringify(audit?.params)).not.toContain(PHONE_HASH)
  })

  it('重复撤回：不改写业务列，但仍写一条审计', async () => {
    const calls = fakeConn([
      { leadId: 'lead_1', phoneHash: null, revokedAt: '2026-12-17 10:00:00' },
    ])

    const result = await revokeLeadSource({
      leadId: 'lead_1',
      actorId: 'admin_1',
      actorRole: 'admin',
      reason: '用户要求删除',
    })

    expect(result).toMatchObject({ revoked: false, alreadyRevoked: true, clearedFields: [] })
    expect(calls.some((call) => call.sql.includes('UPDATE lead_source'))).toBe(false)
    expect(calls.some((call) => call.sql.includes('INSERT INTO lead_pii_access_log'))).toBe(true)
  })

  it('线索不存在时 404', async () => {
    fakeConn([])

    await expect(
      revokeLeadSource({
        leadId: 'missing',
        actorId: 'admin_1',
        actorRole: 'admin',
        reason: '误留资',
      })
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})
