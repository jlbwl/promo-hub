import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * AI 获客线索明细的数据层契约：
 * - 列表只出掩码号（`138****4400`），明文与密文都不进入返回结构；
 * - 掩码三个来源：未注册解 phoneEnc、已注册用账号手机号、兜底只用后四位；
 * - 「查看完整号码」把各类失败收敛成原因枚举，由控制器转成业务提示。
 */

vi.mock('../../db.js', () => ({ query: vi.fn(), queryOne: vi.fn() }))

import { query, queryOne } from '../../db.js'
import { encryptPhone } from '../../internal/pii.js'
import {
  countActorReveals,
  countGlobalReveals,
  listLeadSources,
  revealLeadPhone,
  writePiiAccessLog,
} from '../leadSource.js'

const KEY = Buffer.alloc(32, 9).toString('base64')
const PHONE = '13800004400'

function encFor(leadId: string, channel = 'douyin', campaignId = 'cmp_1'): string {
  return encryptPhone(PHONE, leadId, channel, campaignId)
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.LEAD_PII_KEY_V1 = KEY
})

afterEach(() => {
  delete process.env.LEAD_PII_KEY_V1
})

describe('listLeadSources', () => {
  it('三类号码来源都按掩码输出，且不含明文字段', async () => {
    vi.mocked(query).mockResolvedValue([
      {
        leadId: 'lead_enc',
        phoneTail: '4400',
        phoneEnc: encFor('lead_enc'),
        channel: 'douyin',
        campaignId: 'cmp_1',
        status: 'verified',
        firstTouch: 1,
        registered: 0,
        firstOrder: 0,
        consentAt: '2026-12-16 10:00:00',
        registeredAt: null,
        createdAt: '2026-12-16 10:00:00',
        userPhone: null,
      },
      {
        leadId: 'lead_reg',
        phoneTail: '5678',
        phoneEnc: null,
        channel: 'douyin',
        campaignId: 'cmp_1',
        status: 'registered',
        firstTouch: 0,
        registered: 1,
        firstOrder: 1,
        consentAt: '2026-12-16 09:00:00',
        registeredAt: '2026-12-16 09:30:00',
        createdAt: '2026-12-16 09:00:00',
        userPhone: '13912345678',
      },
      {
        leadId: 'lead_tail',
        phoneTail: '1234',
        phoneEnc: null,
        channel: 'tieba',
        campaignId: '',
        status: 'unverified',
        firstTouch: 0,
        registered: 0,
        firstOrder: 0,
        consentAt: null,
        registeredAt: null,
        createdAt: '2026-12-15 08:00:00',
        userPhone: null,
      },
    ])
    vi.mocked(queryOne).mockResolvedValue({ count: 3 })

    const { list, total } = await listLeadSources({ from: '2026-12-01', to: '2026-12-17' })

    expect(total).toBe(3)
    expect(list.map((item) => item.phoneMasked)).toEqual([
      '138****4400',
      '139****5678',
      '****1234',
    ])
    expect(JSON.stringify(list)).not.toContain('13800004400')
    expect(JSON.stringify(list)).not.toContain('v1:')
    expect(list[0].canReveal).toBe(true)
    expect(list[1].canReveal).toBe(false)
    expect(list[1]).toMatchObject({ registered: true, firstOrder: true })
  })

  it('默认排除已撤回线索，并按渠道追加过滤', async () => {
    vi.mocked(query).mockResolvedValue([])
    vi.mocked(queryOne).mockResolvedValue({ count: 0 })

    await listLeadSources({ from: '2026-12-01', to: '2026-12-17', channel: 'douyin' })

    const sql = String(vi.mocked(query).mock.calls[0][0])
    const params = vi.mocked(query).mock.calls[0][1] as unknown[]

    expect(sql).toContain('ls.consentRevokedAt IS NULL')
    expect(sql).toContain('ls.channel = ?')
    expect(params.slice(0, 3)).toEqual(['2026-12-01 00:00:00', '2026-12-18 00:00:00', 'douyin'])
  })
})

describe('revealLeadPhone', () => {
  it('未注册且有密文可解出明文', async () => {
    vi.mocked(queryOne).mockResolvedValue({
      leadId: 'lead_enc',
      phoneEnc: encFor('lead_enc'),
      channel: 'douyin',
      campaignId: 'cmp_1',
      consentRevokedAt: null,
    })

    await expect(revealLeadPhone('lead_enc')).resolves.toEqual({ ok: true, phone: PHONE })
  })

  it('各种不可解情形都返回原因，不抛异常', async () => {
    // 先按正确密钥造密文，再删密钥验证 key_unavailable（否则造密文本身就会抛错）
    const cipher = encFor('lead_enc')

    vi.mocked(queryOne).mockResolvedValueOnce(null)
    await expect(revealLeadPhone('missing')).resolves.toEqual({ ok: false, reason: 'not_found' })

    vi.mocked(queryOne).mockResolvedValueOnce({
      leadId: 'lead_r',
      phoneEnc: encFor('lead_r'),
      channel: 'douyin',
      campaignId: 'cmp_1',
      consentRevokedAt: '2026-12-16 12:00:00',
    })
    await expect(revealLeadPhone('lead_r')).resolves.toEqual({ ok: false, reason: 'revoked' })

    vi.mocked(queryOne).mockResolvedValueOnce({
      leadId: 'lead_reg',
      phoneEnc: null,
      channel: 'douyin',
      campaignId: 'cmp_1',
      consentRevokedAt: null,
    })
    await expect(revealLeadPhone('lead_reg')).resolves.toEqual({
      ok: false,
      reason: 'cipher_unavailable',
    })

    delete process.env.LEAD_PII_KEY_V1
    vi.mocked(queryOne).mockResolvedValueOnce({
      leadId: 'lead_enc',
      phoneEnc: cipher,
      channel: 'douyin',
      campaignId: 'cmp_1',
      consentRevokedAt: null,
    })
    await expect(revealLeadPhone('lead_enc')).resolves.toEqual({
      ok: false,
      reason: 'key_unavailable',
    })
  })

  it('密文损坏（AAD 不符）返回 decrypt_failed', async () => {
    vi.mocked(queryOne).mockResolvedValue({
      leadId: 'lead_other',
      phoneEnc: encFor('lead_enc'),
      channel: 'douyin',
      campaignId: 'cmp_1',
      consentRevokedAt: null,
    })

    await expect(revealLeadPhone('lead_other')).resolves.toEqual({
      ok: false,
      reason: 'decrypt_failed',
    })
  })
})

describe('审计与限流计数', () => {
  it('审计只写动作与理由，不写号码', async () => {
    vi.mocked(query).mockResolvedValue({ affectedRows: 1 })

    await writePiiAccessLog({
      leadId: 'lead_1',
      actorId: 'admin_1',
      actorRole: 'admin',
      action: 'reveal_phone',
      reason: '客诉',
      reasonNote: '客户投诉需核对号码',
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0',
    })

    const sql = String(vi.mocked(query).mock.calls[0][0])
    const params = vi.mocked(query).mock.calls[0][1] as unknown[]

    expect(sql).toContain('INSERT INTO lead_pii_access_log')
    expect(params).toEqual([
      'lead_1',
      'admin_1',
      'admin',
      'reveal_phone',
      '客诉',
      '客户投诉需核对号码',
      '203.0.113.9',
      'Mozilla/5.0',
    ])
    expect(JSON.stringify(params)).not.toContain(PHONE)
  })

  it('按操作人与全站计数解密次数', async () => {
    vi.mocked(queryOne).mockResolvedValueOnce({ count: '3' }).mockResolvedValueOnce({ count: 7 })

    await expect(countActorReveals('manager_1', '2026-12-17 00:00:00')).resolves.toBe(3)
    await expect(countGlobalReveals('2026-12-17 00:00:00')).resolves.toBe(7)

    const actorSql = String(vi.mocked(queryOne).mock.calls[0][0])
    expect(actorSql).toContain('actorId = ?')
    expect(actorSql).toContain("action = 'reveal_phone'")
  })
})
