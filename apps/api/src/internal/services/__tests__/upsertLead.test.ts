import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * lead_source 幂等 upsert 的**回显**行为。
 *
 * 起因：线上实测同号同渠道同活动、第二次带不同 leadId 提交时，
 * 接口回显的是本次入参 leadId（`isNewLead=true`），但库里因唯一键只更新了
 * lastSeenAt —— 调用方拿这个 leadId 去对账、回填 events 必然找不到记录。
 * 修复要求：写入后按唯一键回查真实行，响应用库里的 leadId 与真实状态。
 */

type Row = {
  leadId: string
  phoneHash: string
  phoneHashKeyId: string
  phoneTail: string
  phoneEnc: string | null
  channel: string
  campaignId: string
  status: string
  promoUserId: string | null
  lastSeenAt: string
}

const h = vi.hoisted(() => {
  const rows: Row[] = []
  const users = new Map<string, { id: string; acquiredChannel: string }>()
  const updateUsersCalls: unknown[][] = []

  const execute = vi.fn(async (sql: string, params: unknown[]) => {
    const s = sql.trim()
    if (s.startsWith('INSERT INTO lead_source')) {
      const [, phoneHash, phoneHashKeyId, phoneTail, phoneEnc, channel, campaignId, status, , promoUserId] =
        params as string[]
      const dup = rows.find(
        (r) => r.phoneHash === phoneHash && r.channel === channel && r.campaignId === campaignId
      )
      if (dup) {
        // ON DUPLICATE KEY UPDATE lastSeenAt = NOW()
        dup.lastSeenAt = 'updated'
        return [{ affectedRows: 2 }, []]
      }
      rows.push({
        leadId: params[0] as string,
        phoneHash,
        phoneHashKeyId,
        phoneTail,
        phoneEnc: phoneEnc ?? null,
        channel,
        campaignId,
        status,
        promoUserId: (promoUserId as string) ?? null,
        lastSeenAt: 'inserted',
      })
      return [{ affectedRows: 1 }, []]
    }
    if (s.startsWith('SELECT leadId, phoneTail, status, promoUserId, phoneEnc FROM lead_source')) {
      const [phoneHash, channel, campaignId] = params as string[]
      const hit = rows.find(
        (r) => r.phoneHash === phoneHash && r.channel === channel && r.campaignId === campaignId
      )
      return [hit ? [{ ...hit }] : [], []]
    }
    if (s.startsWith('UPDATE users')) {
      updateUsersCalls.push(params)
      return [{ affectedRows: 1 }, []]
    }
    return [{ affectedRows: 0 }, []]
  })

  const queryOne = vi.fn(async (sql: string, params: unknown[]) => {
    const s = sql.trim()
    if (s.includes('FROM users')) return users.get(params[0] as string) ?? null
    if (s.includes('WHERE leadId = ?')) {
      const hit = rows.find((r) => r.leadId === params[0])
      return hit ? { ...hit, consentRevokedAt: null } : null
    }
    if (s.includes('FROM lead_source WHERE phoneHash = ?')) {
      const hit = rows.find((r) => r.phoneHash === params[0])
      return hit ? { leadId: hit.leadId } : null
    }
    return null
  })

  return { rows, users, updateUsersCalls, execute, queryOne }
})

vi.mock('../../../db.js', () => ({
  query: vi.fn(async () => []),
  queryOne: h.queryOne,
  withTransaction: async (fn: (conn: unknown) => Promise<unknown>) => fn({ execute: h.execute }),
}))

const { upsertLead } = await import('../leads.js')

const PHONE = '13900000004'
const OCCURRED_AT = '2026-12-16T10:00:00.000Z'
const CONSENT = {
  version: '2026-12-16',
  textHash: 'f'.repeat(64),
  source: 'h5_form',
  acceptedAt: OCCURRED_AT,
}

const baseInput = (leadId: string) => ({
  leadId,
  phone: PHONE,
  channel: 'douyin',
  campaignId: 'test-upsert',
  consent: CONSENT,
  occurredAt: OCCURRED_AT,
})

describe('upsertLead 幂等回显', () => {
  beforeEach(() => {
    h.rows.length = 0
    h.users.clear()
    h.updateUsersCalls.length = 0
    h.execute.mockClear()
    h.queryOne.mockClear()
    process.env.INTERNAL_PHONE_HASH_KEY = Buffer.alloc(32, 7).toString('base64')
    delete process.env.LEAD_PII_KEY_V1
  })

  it('首次插入：isNewLead=true 且回显入参 leadId', async () => {
    const r = await upsertLead(baseInput('lead_aaa'))

    expect(r.isNewLead).toBe(true)
    expect(r.leadId).toBe('lead_aaa')
    expect(r.leadStatus).toBe('unverified')
    expect(r.matchStatus).toBe('unmatched')
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0].lastSeenAt).toBe('inserted')
  })

  it('同号同渠道同活动、第二次带不同 leadId：回显首条 leadId 且 isNewLead=false', async () => {
    const first = await upsertLead(baseInput('lead_aaa'))
    const second = await upsertLead(baseInput('lead_bbb'))

    expect(first.leadId).toBe('lead_aaa')
    expect(second.leadId).toBe('lead_aaa') // ← 库里真实行，不是入参 lead_bbb
    expect(second.isNewLead).toBe(false)
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0].lastSeenAt).toBe('updated') // lastSeenAt 仍正常刷新
  })

  it('更新时其他字段以库为准，不被本次入参污染', async () => {
    // 首次：库里还没有对应用户
    await upsertLead(baseInput('lead_aaa'))

    // 第二次：同号，但此时 users 已有该号 → 本次入参能算出 matched / verified
    const hash = (await import('../../phone/hash.js')).hashPhone(PHONE)
    h.users.set(hash, { id: 'user_1', acquiredChannel: '' })

    const second = await upsertLead({ ...baseInput('lead_bbb'), phoneVerified: true })

    expect(second.leadId).toBe('lead_aaa')
    expect(second.matchStatus).toBe('unmatched') // 不因本次命中用户就改成 matched
    expect(second.leadStatus).toBe('unverified') // ON DUPLICATE 不更新 status
    expect(second.promoUserId).toBeUndefined()
    expect(second.phoneEncStored).toBe(false) // 库里没写密文，不因本次配置了 key 就报 true
    expect(h.rows[0].promoUserId).toBeNull() // 库未被污染

    // 老用户补渠道归因仍会发生（这是独立的、有意的写入）
    expect(h.updateUsersCalls).toHaveLength(1)
  })

  it('并发抢占：插入时命中别人的行，返回那一行而不是本次 leadId', async () => {
    // 模拟"另一次请求已先插入同号行"，本次请求进入 INSERT 分支后才发现
    h.rows.push({
      leadId: 'lead_first_winner',
      phoneHash: (await import('../../phone/hash.js')).hashPhone(PHONE),
      phoneHashKeyId: 'h1',
      phoneTail: '0004',
      phoneEnc: null,
      channel: 'douyin',
      campaignId: 'test-upsert',
      status: 'unverified',
      promoUserId: null,
      lastSeenAt: 'inserted',
    })

    const r = await upsertLead(baseInput('lead_late'))

    expect(r.leadId).toBe('lead_first_winner')
    expect(r.isNewLead).toBe(false)
    expect(h.rows).toHaveLength(1)
  })
})
