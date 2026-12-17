import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decryptPhone, encryptPhone, piiKeyConfigured } from '../pii.js'

/**
 * 回访密文的加解密闭环。
 *
 * 关注点不是"能解出来"，而是失败路径必须收敛成 null：
 * 密文被跨记录搬运（AAD 不匹配）、被篡改、密钥缺失时都不能抛异常回显细节。
 */

const KEY = Buffer.alloc(32, 7).toString('base64')
const LEAD = { leadId: 'lead_1', channel: 'douyin', campaignId: 'cmp_1' }

beforeEach(() => {
  process.env.LEAD_PII_KEY_V1 = KEY
})

afterEach(() => {
  delete process.env.LEAD_PII_KEY_V1
})

describe('encryptPhone / decryptPhone', () => {
  it('同一记录可解回原号码', () => {
    const enc = encryptPhone('13800004400', LEAD.leadId, LEAD.channel, LEAD.campaignId)

    expect(enc.startsWith('v1:')).toBe(true)
    expect(decryptPhone(enc, LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBe('13800004400')
  })

  it('AAD 不匹配（密文被搬运到别的线索）返回 null', () => {
    const enc = encryptPhone('13800004400', LEAD.leadId, LEAD.channel, LEAD.campaignId)

    expect(decryptPhone(enc, 'lead_2', LEAD.channel, LEAD.campaignId)).toBeNull()
    expect(decryptPhone(enc, LEAD.leadId, 'tieba', LEAD.campaignId)).toBeNull()
    expect(decryptPhone(enc, LEAD.leadId, LEAD.channel, 'cmp_2')).toBeNull()
  })

  it('密文被篡改或格式不符返回 null', () => {
    const enc = encryptPhone('13800004400', LEAD.leadId, LEAD.channel, LEAD.campaignId)
    const body = enc.slice(3)
    const tampered = `v1:${body.slice(0, 10)}${body.slice(10, 12) === 'AA' ? 'BB' : 'AA'}${body.slice(12)}`

    expect(decryptPhone(tampered, LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBeNull()
    expect(decryptPhone('v2:abcd', LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBeNull()
    expect(decryptPhone('', LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBeNull()
  })

  it('密钥缺失或长度非法时不抛异常，返回 null', () => {
    const enc = encryptPhone('13800004400', LEAD.leadId, LEAD.channel, LEAD.campaignId)
    delete process.env.LEAD_PII_KEY_V1

    expect(piiKeyConfigured()).toBe(false)
    expect(decryptPhone(enc, LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBeNull()

    process.env.LEAD_PII_KEY_V1 = 'short'
    expect(decryptPhone(enc, LEAD.leadId, LEAD.channel, LEAD.campaignId)).toBeNull()
  })
})
