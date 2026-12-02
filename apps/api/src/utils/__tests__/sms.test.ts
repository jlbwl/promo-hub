import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  generateSmsCode,
  saveSmsCode,
  verifySmsCode,
  deleteSmsCode,
} from '../sms.js'

describe('sms utils', () => {
  describe('generateSmsCode', () => {
    it('should generate 6-digit code', () => {
      const code = generateSmsCode()
      expect(code).toHaveLength(6)
      expect(/^\d{6}$/.test(code)).toBe(true)
    })

    it('should generate different codes on each call', () => {
      const codes = new Set()
      for (let i = 0; i < 100; i++) {
        codes.add(generateSmsCode())
      }
      expect(codes.size).toBeGreaterThan(90) // 可能有重复，但概率很低
    })

    it('should generate numeric codes only', () => {
      const code = generateSmsCode()
      expect(Number.isNaN(Number(code))).toBe(false)
    })
  })

  describe('saveSmsCode, verifySmsCode, deleteSmsCode', () => {
    const testPhone = '13800138000'
    const testCode = '123456'

    beforeEach(async () => {
      // Clear any existing state
      await deleteSmsCode(testPhone)
    })

    it('should verify correct code', async () => {
      await saveSmsCode(testPhone, testCode)
      expect(await verifySmsCode(testPhone, testCode)).toBe(true)
    })

    it('should reject wrong code', async () => {
      await saveSmsCode(testPhone, testCode)
      expect(await verifySmsCode(testPhone, '654321')).toBe(false)
    })

    it('should reject expired code', async () => {
      // 使用 vi.useFakeTimers 来控制时间
      const now = Date.now()
      vi.setSystemTime(now)
      await saveSmsCode(testPhone, testCode, 0)
      
      // 时间向前推进1秒
      vi.setSystemTime(now + 1000)
      expect(await verifySmsCode(testPhone, testCode)).toBe(false)
      
      vi.useRealTimers()
    })

    it('should delete code', async () => {
      await saveSmsCode(testPhone, testCode)
      await deleteSmsCode(testPhone)
      expect(await verifySmsCode(testPhone, testCode)).toBe(false)
    })

    it('should handle non-existent phone gracefully', async () => {
      expect(await verifySmsCode('nonexistent', '123456')).toBe(false)
    })

    it('should handle non-existent phone deletion gracefully', async () => {
      await expect(deleteSmsCode('nonexistent')).resolves.toBeUndefined()
    })

    it('should use custom expiry time', async () => {
      await saveSmsCode(testPhone, testCode, 3600)
      expect(await verifySmsCode(testPhone, testCode)).toBe(true)
    })
  })
})
