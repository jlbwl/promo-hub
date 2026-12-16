import { describe, expect, it } from 'vitest'
import {
  buildCanonicalString,
  canonicalQuery,
  parseInternalKeys,
  signCanonical,
  verifySignature,
} from '../hmac.js'
import { bypassPaths } from '../../routes/index.js'

const KEYS = { 'growth-2026a': 'secret-a', 'growth-2026b': 'secret-b' }

const parts = {
  method: 'POST',
  path: '/internal/v1/leads',
  query: '',
  timestamp: '1766000000',
  nonce: 'abcdef123456',
  body: Buffer.from('{"a":1}', 'utf8'),
}

describe('internal HMAC 鉴权', () => {
  it('parseInternalKeys 支持主备多 key，并容忍外层引号', () => {
    expect(parseInternalKeys('{"growth-2026a":"a","growth-2026b":"b"}')).toEqual({
      'growth-2026a': 'a',
      'growth-2026b': 'b',
    })
    expect(parseInternalKeys("'{\"k\":\"v\"}'")).toEqual({ k: 'v' })
    expect(parseInternalKeys('')).toEqual({})
    expect(parseInternalKeys('not-json')).toEqual({})
  })

  it('canonicalQuery 按 key 字典序升序，保证两端拼接一致', () => {
    expect(canonicalQuery('b=2&a=1')).toBe('a=1&b=2')
    expect(canonicalQuery('')).toBe('')
  })

  it('签名串为 6 段，body 段是 SHA256 而非原文', () => {
    const canonical = buildCanonicalString(parts)
    const lines = canonical.split('\n')
    expect(lines).toHaveLength(6)
    expect(lines[0]).toBe('POST')
    expect(lines[5]).toMatch(/^[a-f0-9]{64}$/)
  })

  it('正确签名通过，篡改 body/路径/时间戳均失败', () => {
    const canonical = buildCanonicalString(parts)
    const signature = signCanonical(KEYS['growth-2026a'], canonical)

    expect(
      verifySignature({ ...parts, keyId: 'growth-2026a', signature, keys: KEYS, nowSeconds: 1766000000 })
    ).toEqual({ ok: true, keyId: 'growth-2026a' })

    expect(
      verifySignature({
        ...parts,
        body: Buffer.from('{"a":2}', 'utf8'),
        keyId: 'growth-2026a',
        signature,
        keys: KEYS,
        nowSeconds: 1766000000,
      })
    ).toEqual({ ok: false, reason: 'signature-invalid' })

    expect(
      verifySignature({
        ...parts,
        path: '/internal/v1/events',
        keyId: 'growth-2026a',
        signature,
        keys: KEYS,
        nowSeconds: 1766000000,
      })
    ).toEqual({ ok: false, reason: 'signature-invalid' })
  })

  it('时间戳超出 ±300s 窗口失败', () => {
    const signature = signCanonical(KEYS['growth-2026a'], buildCanonicalString(parts))
    expect(
      verifySignature({ ...parts, keyId: 'growth-2026a', signature, keys: KEYS, nowSeconds: 1766000301 })
    ).toEqual({ ok: false, reason: 'timestamp-window' })
    expect(
      verifySignature({ ...parts, keyId: 'growth-2026a', signature, keys: KEYS, nowSeconds: 1766000300 })
    ).toEqual({ ok: true, keyId: 'growth-2026a' })
  })

  it('未知 keyId 直接拒绝；另一把 key 的签名不能互用', () => {
    const signature = signCanonical(KEYS['growth-2026a'], buildCanonicalString(parts))
    expect(
      verifySignature({ ...parts, keyId: 'nope', signature, keys: KEYS, nowSeconds: 1766000000 })
    ).toEqual({ ok: false, reason: 'key-disabled' })
    expect(
      verifySignature({ ...parts, keyId: 'growth-2026b', signature, keys: KEYS, nowSeconds: 1766000000 })
    ).toEqual({ ok: false, reason: 'signature-invalid' })
  })

  it('bypassPaths 白名单里不允许出现 internal（防后人把 internal 挪到 CSRF 之后）', () => {
    expect(bypassPaths).toEqual([])
    expect(bypassPaths.some((p) => p.toLowerCase().includes('internal'))).toBe(false)
  })
})
