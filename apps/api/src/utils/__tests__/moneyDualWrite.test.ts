import { describe, it, expect } from 'vitest'
import { readYuan, strictYuanToCents, toCents, toYuan } from '../moneyDualWrite.js'

describe('moneyDualWrite', () => {
  it('toCents 将元转分并四舍五入到整数分', () => {
    expect(toCents(199)).toBe(19900)
    expect(toCents('19.99')).toBe(1999)
    expect(toCents(0.1 + 0.2)).toBe(30)
    expect(toCents(null)).toBeNull()
    expect(toCents('')).toBeNull()
    expect(toCents('abc')).toBeNull()
  })

  it('toYuan 将分转元并保留两位小数', () => {
    expect(toYuan(19900)).toBe(199)
    expect(toYuan(1999)).toBe(19.99)
    expect(toYuan(1)).toBe(0.01)
    expect(toYuan(undefined)).toBeNull()
    expect(toYuan('')).toBeNull()
  })

  it('readYuan 优先读取分，分为 NULL 时回退元', () => {
    expect(readYuan(19900, 1)).toBe(199)
    expect(readYuan(null, '199')).toBe(199)
    expect(readYuan(undefined, 19.99)).toBe(19.99)
    expect(readYuan(null, null, 7)).toBe(7)
  })

  it('readYuan 忽略非法的分值并回退元', () => {
    expect(readYuan('oops', 12.5)).toBe(12.5)
  })

  describe('strictYuanToCents 金额入参边界', () => {
    it('合法值精确到分', () => {
      expect(strictYuanToCents(199)).toBe(19900)
      expect(strictYuanToCents('19.9')).toBe(1990)
      expect(strictYuanToCents('19.99')).toBe(1999)
      expect(strictYuanToCents('0.01')).toBe(1)
      expect(strictYuanToCents(0)).toBe(0)
      expect(strictYuanToCents(' 12 ')).toBe(1200)
    })

    it('负数、3 位小数、非数字、空值一律拒绝（不静默取整）', () => {
      expect(strictYuanToCents(-1)).toBeNull()
      expect(strictYuanToCents('-1')).toBeNull()
      expect(strictYuanToCents(1.234)).toBeNull()
      expect(strictYuanToCents('1.234')).toBeNull()
      expect(strictYuanToCents('abc')).toBeNull()
      expect(strictYuanToCents('')).toBeNull()
      expect(strictYuanToCents(null)).toBeNull()
      expect(strictYuanToCents(undefined)).toBeNull()
      expect(strictYuanToCents(Number.NaN)).toBeNull()
      expect(strictYuanToCents(Number.POSITIVE_INFINITY)).toBeNull()
    })

    it('超出安全整数范围拒绝，避免分精度丢失', () => {
      expect(strictYuanToCents(Number.MAX_SAFE_INTEGER)).toBeNull()
      expect(strictYuanToCents('99999999999999999')).toBeNull()
    })

    it('浮点误差在 1e-6 内仍按整数分接受', () => {
      expect(strictYuanToCents(0.1 + 0.2)).toBe(30)
      expect(strictYuanToCents(19.99 * 1.0000000001)).toBe(1999)
    })
  })
})
