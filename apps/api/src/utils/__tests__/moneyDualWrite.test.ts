import { describe, it, expect } from 'vitest'
import { readYuan, toCents, toYuan } from '../moneyDualWrite.js'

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
})
