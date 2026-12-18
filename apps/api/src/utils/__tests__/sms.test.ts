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
    const testScene = 'user-login' as const
    const testPhone = '13800138000'
    const testCode = '123456'

    beforeEach(async () => {
      // Clear any existing state
      await deleteSmsCode(testScene, testPhone)
    })

    it('should verify correct code', async () => {
      await saveSmsCode(testScene, testPhone, testCode)
      expect(await verifySmsCode(testScene, testPhone, testCode)).toBe(true)
    })

    it('should reject wrong code', async () => {
      await saveSmsCode(testScene, testPhone, testCode)
      expect(await verifySmsCode(testScene, testPhone, '654321')).toBe(false)
    })

    it('should reject expired code', async () => {
      // 使用 vi.useFakeTimers 来控制时间
      const now = Date.now()
      vi.setSystemTime(now)
      await saveSmsCode(testScene, testPhone, testCode, 0)

      // 时间向前推进1秒
      vi.setSystemTime(now + 1000)
      expect(await verifySmsCode(testScene, testPhone, testCode)).toBe(false)

      vi.useRealTimers()
    })

    it('should delete code', async () => {
      await saveSmsCode(testScene, testPhone, testCode)
      await deleteSmsCode(testScene, testPhone)
      expect(await verifySmsCode(testScene, testPhone, testCode)).toBe(false)
    })

    it('should handle non-existent phone gracefully', async () => {
      expect(await verifySmsCode(testScene, 'nonexistent', '123456')).toBe(false)
    })

    it('should handle non-existent phone deletion gracefully', async () => {
      await expect(deleteSmsCode(testScene, 'nonexistent')).resolves.toBeUndefined()
    })

    it('should use custom expiry time', async () => {
      await saveSmsCode(testScene, testPhone, testCode, 3600)
      expect(await verifySmsCode(testScene, testPhone, testCode)).toBe(true)
    })
  })

  describe('场景命名空间隔离', () => {
    const phone = '13900139111'
    const userCode = '111111'
    const adminCode = '222222'

    beforeEach(async () => {
      await deleteSmsCode('user-login', phone)
      await deleteSmsCode('admin-delete', phone)
    })

    it('同号不同场景的验证码互不覆盖', async () => {
      await saveSmsCode('user-login', phone, userCode)
      await saveSmsCode('admin-delete', phone, adminCode)

      expect(await verifySmsCode('user-login', phone, userCode)).toBe(true)
      expect(await verifySmsCode('admin-delete', phone, adminCode)).toBe(true)
    })

    it('用户登录的验证码不能通过管理端删除校验', async () => {
      await saveSmsCode('user-login', phone, userCode)

      expect(await verifySmsCode('admin-delete', phone, userCode)).toBe(false)
      // 删除校验失败不应消耗用户登录场景的验证码与失败次数
      expect(await verifySmsCode('user-login', phone, userCode)).toBe(true)
    })

    it('消费一个场景的验证码不影响其它场景', async () => {
      await saveSmsCode('user-login', phone, userCode)
      await saveSmsCode('admin-delete', phone, adminCode)

      expect(await verifySmsCode('user-login', phone, userCode)).toBe(true)
      expect(await verifySmsCode('admin-delete', phone, adminCode)).toBe(true)
    })
  })
})
