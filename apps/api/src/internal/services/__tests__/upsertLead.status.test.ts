import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `upsertLead` 与「已注册」事实的一致性。
 *
 * 线上口径：upsertLead 建行时若该号码已注册（users 里查得到），会写 promoUserId/registeredAt，
 * 但 status 仍是 unverified —— 明细里 status 与 registered=true 自相矛盾。
 * 要求：
 * 1. promoUserId 非空 ⇒ status 直接是既有枚举值 registered（与 backfillLeadRegistered 同口径）；
 * 2. ON DUPLICATE KEY UPDATE 分支同步补写 promoUserId/registeredAt 并推进 status；
 * 3. 撤回行（consentRevokedAt 非空 / status='revoked'）不得被改写。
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
  registeredAt: string | null
  consentRevokedAt: string | null
  lastSeenAt: string
}

const h = vi.hoisted(() => {
  const rows: Row[] = []
  const users = new Map<string, { id: string; acquiredChannel: string }>()
  /** 每条 INSERT 原文，用来断言撤回保护确实写进了 SQL（而不只是靠 mock 兜住） */
  const insertSqls: string[] = []

  const execute = vi.fn(async (sql: string, params: unknown[]) => {
    const s = sql.trim()
    if (s.startsWith('INSERT INTO lead_source')) {
      insertSqls.push(s)
      const p = params as unknown[]
      const phoneHash = p[1] as string
      const channel = p[5] as string
      const campaignId = p[6] as string
      const status = p[7] as string
      const promoUserId = (p[9] as string | null) ?? null
      const registeredAt = (p[16] as string | null) ?? null
      const dup = rows.find(
        (r) => r.phoneHash === phoneHash && r.channel === channel && r.campaignId === campaignId
      )
      if (dup) {
        // 模拟 ON DUPLICATE KEY UPDATE：从左到右赋值，撤回行整段跳过
        const writable = dup.consentRevokedAt === null && dup.status !== 'revoked'
        if (writable && promoUserId) {
          dup.registeredAt = dup.registeredAt ?? registeredAt
          if (!dup.promoUserId) dup.promoUserId = promoUserId
        }
        if (writable && dup.promoUserId) dup.status = 'registered'
        dup.lastSeenAt = 'updated'
        return [{ affectedRows: 2 }, []]
      }
      rows.push({
        leadId: p[0] as string,
        phoneHash,
        phoneHashKeyId: p[2] as string,
        phoneTail: p[3] as string,
        phoneEnc: (p[4] as string | null) ?? null,
        channel,
        campaignId,
        status,
        promoUserId,
        registeredAt,
        consentRevokedAt: null,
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
    return [{ affectedRows: 0 }, []]
  })

  const queryOne = vi.fn(async (sql: string, params: unknown[]) => {
    const s = sql.trim()
    if (s.includes('FROM users')) return users.get(params[0] as string) ?? null
    if (s.includes('WHERE leadId = ?')) {
      const hit = rows.find((r) => r.leadId === params[0])
      return hit ? { ...hit } : null
    }
    if (s.includes('FROM lead_source WHERE phoneHash = ?')) {
      const hit = rows.find((r) => r.phoneHash === params[0])
      return hit ? { leadId: hit.leadId } : null
    }
    return null
  })

  return { rows, users, insertSqls, execute, queryOne }
})

vi.mock('../../../db.js', () => ({
  query: vi.fn(async () => []),
  queryOne: h.queryOne,
  withTransaction: async (fn: (conn: unknown) => Promise<unknown>) => fn({ execute: h.execute }),
}))

const { upsertLead } = await import('../leads.js')
const { hashPhone } = await import('../../phone/hash.js')

// 测试号（非真实用户），后 4 位与下方模拟行保持一致
const PHONE = '13900004400'
const OCCURRED_AT = '2026-12-16T10:00:00.000Z'
/** 东八区墙钟（formatMySQLDateTime 口径） */
const OCCURRED_AT_DB = '2026-12-16 18:00:00'
const CONSENT = {
  version: '2026-12-16',
  textHash: 'f'.repeat(64),
  source: 'h5_form',
  acceptedAt: OCCURRED_AT,
}

const baseInput = (leadId: string, extra: Record<string, unknown> = {}) => ({
  leadId,
  phone: PHONE,
  channel: 'douyin',
  campaignId: 'status-fix',
  consent: CONSENT,
  occurredAt: OCCURRED_AT,
  ...extra,
})

const latestInsertSql = () => h.insertSqls[h.insertSqls.length - 1]

describe('upsertLead：status 必须与「已注册」事实一致', () => {
  beforeEach(() => {
    h.rows.length = 0
    h.users.clear()
    h.insertSqls.length = 0
    h.execute.mockClear()
    h.queryOne.mockClear()
    process.env.INTERNAL_PHONE_HASH_KEY = Buffer.alloc(32, 7).toString('base64')
    delete process.env.LEAD_PII_KEY_V1
  })

  it('已注册号新建：status 直接为 registered，promoUserId 与 users 一致', async () => {
    h.users.set(hashPhone(PHONE), { id: 'user_4400', acquiredChannel: '' })

    const r = await upsertLead(baseInput('lead_reg_1'))

    expect(r.isNewLead).toBe(true)
    expect(r.leadStatus).toBe('registered')
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0].status).toBe('registered')
    expect(h.rows[0].promoUserId).toBe('user_4400')
    expect(h.rows[0].registeredAt).toBe(OCCURRED_AT_DB)
  })

  it('未注册号新建：仍是 unverified，promoUserId 为空', async () => {
    const r = await upsertLead(baseInput('lead_new_1'))

    expect(r.leadStatus).toBe('unverified')
    expect(r.matchStatus).toBe('unmatched')
    expect(h.rows[0].status).toBe('unverified')
    expect(h.rows[0].promoUserId).toBeNull()
    expect(h.rows[0].registeredAt).toBeNull()
  })

  it('ON DUPLICATE 更新路径：补写 promoUserId/registeredAt 并把 status 推进到 registered', async () => {
    // 首次留资时该号还没注册
    await upsertLead(baseInput('lead_dup_1'))
    expect(h.rows[0].status).toBe('unverified')

    // 之后注册了，同号同渠道同活动再次留资（换 leadId 会命中唯一键）
    h.users.set(hashPhone(PHONE), { id: 'user_4400', acquiredChannel: 'douyin' })
    const second = await upsertLead(baseInput('lead_dup_2'))

    expect(second.leadId).toBe('lead_dup_1') // 复用首条，不新建
    expect(second.isNewLead).toBe(false)
    expect(second.leadStatus).toBe('registered')
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0].status).toBe('registered')
    expect(h.rows[0].promoUserId).toBe('user_4400')
    expect(h.rows[0].registeredAt).toBe(OCCURRED_AT_DB)
  })

  it('ON DUPLICATE 再次命中不覆盖 registeredAt 首值', async () => {
    h.users.set(hashPhone(PHONE), { id: 'user_4400', acquiredChannel: 'douyin' })
    await upsertLead(baseInput('lead_dup_3'))

    const firstRegisteredAt = h.rows[0].registeredAt
    await upsertLead(
      baseInput('lead_dup_4', {
        occurredAt: '2026-12-17T02:00:00.000Z',
        campaignId: 'status-fix',
      })
    )

    expect(h.rows[0].status).toBe('registered')
    expect(h.rows[0].registeredAt).toBe(firstRegisteredAt)
  })

  it('撤回行不被改写：status/promoUserId/registeredAt 都保持撤回后的样子', async () => {
    // 撤回后 promoUserId 已被清空、status=revoked（见 revokeConsent）
    h.rows.push({
      leadId: 'lead_revoked',
      phoneHash: hashPhone(PHONE),
      phoneHashKeyId: 'h1',
      phoneTail: '4400',
      phoneEnc: null,
      channel: 'douyin',
      campaignId: 'status-fix',
      status: 'revoked',
      promoUserId: null,
      registeredAt: null,
      consentRevokedAt: '2026-12-16 09:00:00',
      lastSeenAt: 'inserted',
    })
    // 该号又注册了，再次留资不得复活
    h.users.set(hashPhone(PHONE), { id: 'user_4400', acquiredChannel: '' })

    const r = await upsertLead(baseInput('lead_after_revoke'))

    expect(r.leadId).toBe('lead_revoked')
    expect(r.leadStatus).toBe('revoked')
    expect(r.isNewLead).toBe(false)
    expect(h.rows).toHaveLength(1)
    expect(h.rows[0].status).toBe('revoked')
    expect(h.rows[0].promoUserId).toBeNull()
    expect(h.rows[0].registeredAt).toBeNull()
  })

  it('SQL 里带上撤回保护与已注册推进，不靠调用方兜底', async () => {
    await upsertLead(baseInput('lead_sql_1'))
    const sql = latestInsertSql()

    expect(sql).toContain('ON DUPLICATE KEY UPDATE')
    expect(sql).toContain('VALUES(promoUserId)')
    expect(sql).toContain("status <> 'revoked'")
    expect(sql).toContain('consentRevokedAt IS NULL')
    expect(sql).toContain("'registered'")
    expect(sql).toContain('IFNULL(registeredAt, VALUES(registeredAt))')
  })
})
