import { describe, expect, it } from 'vitest'
import {
  generateInviteCode,
  INVITE_CODE_ALPHABET,
  isValidInviteCode,
  normalizeInviteCode,
} from '../inviteCode.js'

describe('inviteCode', () => {
  it('生成的邀请码长度默认 8 且只包含安全字母表字符', () => {
    const codes = Array.from({ length: 200 }, () => generateInviteCode())
    for (const code of codes) {
      expect(code).toHaveLength(8)
      for (const char of code) expect(INVITE_CODE_ALPHABET).toContain(char)
    }
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('支持自定义长度并拒绝越界长度', () => {
    expect(generateInviteCode(6)).toHaveLength(6)
    expect(generateInviteCode(12)).toHaveLength(12)
    expect(() => generateInviteCode(5)).toThrow(RangeError)
    expect(() => generateInviteCode(13)).toThrow(RangeError)
    expect(() => generateInviteCode(8.5)).toThrow(RangeError)
  })

  it('归一化会去除空白与连字符并转大写', () => {
    expect(normalizeInviteCode(' ab-cd 23 ')).toBe('ABCD23')
    expect(normalizeInviteCode(null)).toBe('')
    expect(normalizeInviteCode(undefined)).toBe('')
  })

  it('校验拒绝易混字符与非法长度', () => {
    expect(isValidInviteCode('ABCD2345')).toBe(true)
    expect(isValidInviteCode('abcd-2345')).toBe(true)
    expect(isValidInviteCode('ABCD23')).toBe(true)
    expect(isValidInviteCode('ABCDE')).toBe(false)
    expect(isValidInviteCode('ABCDEFGHJKLMN')).toBe(false)
    expect(isValidInviteCode('ABCD234O')).toBe(false)
    expect(isValidInviteCode('ABCD2340')).toBe(false)
    expect(isValidInviteCode('ABCD234I')).toBe(false)
    expect(isValidInviteCode('ABCD2341')).toBe(false)
  })
})